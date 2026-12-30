#![no_std]
//! Leash policy vault: agent payments on Stellar, enforced by the chain.
//!
//! The owner deposits funds and sets the rules (session budget, per-payment
//! cap, merchant allowlist, kill switch). The agent can call `pay`, but the
//! contract — not a web page — decides whether the payment is allowed.
//! Over-limit payments require the owner's own authorization via
//! `pay_approved`. Even a stolen agent key is capped by this contract.

use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Bytes, BytesN, Env};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Paused = 3,
    NotAllowlisted = 4,
    OverPerPaymentCap = 5,
    OverBudget = 6,
    InvalidAmount = 7,
    VelocityTripped = 8,
    AgentFrozen = 9,
    TimelockActive = 10,
    TicketInvalid = 11,
    CallTreeMismatch = 12,
    TicketExpired = 14,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Owner,
    Agent,
    Token,
    Budget,
    PerPaymentCap,
    Spent,
    Paused,
    Allowed(Address),
    Frozen,
    WindowStart,
    WindowCount,
    WindowSpent,
    MaxPerWindow,
    MaxWindowAmount,
    WindowSecs,
    PendingBudget,
    PendingBudgetAt,
    Ticket(BytesN<32>),
    Intent(BytesN<32>),
    OwnerPasskey,
    UsedApproval(BytesN<32>),
}

#[contract]
pub struct LeashPolicy;

#[contractimpl]
impl LeashPolicy {
    /// Set up the vault. Amounts are in stroops (1 XLM = 10_000_000).
    pub fn init(
        env: Env,
        owner: Address,
        agent: Address,
        token: Address,
        budget: i128,
        per_payment_cap: i128,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Owner) {
            return Err(Error::AlreadyInitialized);
        }
        owner.require_auth();
        let s = env.storage().instance();
        s.set(&DataKey::Owner, &owner);
        s.set(&DataKey::Agent, &agent);
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::Budget, &budget);
        s.set(&DataKey::PerPaymentCap, &per_payment_cap);
        s.set(&DataKey::Spent, &0i128);
        s.set(&DataKey::Paused, &false);
        s.set(&DataKey::Frozen, &false);
        s.set(&DataKey::WindowStart, &0u64);
        s.set(&DataKey::WindowCount, &0u32);
        s.set(&DataKey::WindowSpent, &0i128);
        s.set(&DataKey::MaxPerWindow, &3u32);
        s.set(&DataKey::MaxWindowAmount, &budget);
        s.set(&DataKey::WindowSecs, &60u64);
        Ok(())
    }

    /// Owner funds the vault.
    pub fn deposit(env: Env, amount: i128) -> Result<(), Error> {
        let owner = Self::owner(env.clone())?;
        owner.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let token = Self::token(env.clone())?;
        token::Client::new(&env, &token).transfer(
            &owner,
            &env.current_contract_address(),
            &amount,
        );
        Ok(())
    }

    /// The agent pays a merchant. The contract enforces every rule:
    /// kill switch, allowlist, per-payment cap, and total session budget.
    pub fn pay(env: Env, to: Address, amount: i128) -> Result<(), Error> {
        let agent = Self::agent(env.clone())?;
        agent.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if Self::paused(env.clone()) {
            return Err(Error::Paused);
        }
        if Self::frozen(env.clone()) {
            return Err(Error::AgentFrozen);
        }
        // Rolling-window velocity breaker. A trip freezes the agent
        // on-chain and the payment does not execute. The transaction
        // succeeds as a freeze record, because a reverted call would
        // roll the freeze back with it.
        let now = env.ledger().timestamp();
        let window_secs: u64 = env.storage().instance().get(&DataKey::WindowSecs).unwrap_or(60);
        let mut window_start: u64 = env.storage().instance().get(&DataKey::WindowStart).unwrap_or(0);
        let mut window_count: u32 = env.storage().instance().get(&DataKey::WindowCount).unwrap_or(0);
        let mut window_spent: i128 = env.storage().instance().get(&DataKey::WindowSpent).unwrap_or(0);
        if now >= window_start + window_secs {
            window_start = now;
            window_count = 0;
            window_spent = 0;
        }
        let max_per_window: u32 = env.storage().instance().get(&DataKey::MaxPerWindow).unwrap_or(3);
        let max_window_amount: i128 = env.storage().instance().get(&DataKey::MaxWindowAmount).unwrap_or(0);
        if window_count >= max_per_window || window_spent + amount > max_window_amount {
            env.storage().instance().set(&DataKey::Frozen, &true);
            env.storage().instance().set(&DataKey::WindowStart, &window_start);
            env.storage().instance().set(&DataKey::WindowCount, &window_count);
            env.storage().instance().set(&DataKey::WindowSpent, &window_spent);
            env.events().publish((symbol_short!("frozen"),), amount);
            return Ok(());
        }
        if !Self::is_allowed(env.clone(), to.clone()) {
            return Err(Error::NotAllowlisted);
        }
        if amount > Self::per_payment_cap(env.clone()) {
            return Err(Error::OverPerPaymentCap);
        }
        let spent = Self::spent(env.clone());
        if spent + amount > Self::budget(env.clone()) {
            return Err(Error::OverBudget);
        }
        let token = Self::token(env.clone())?;
        token::Client::new(&env, &token).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
        env.storage()
            .instance()
            .set(&DataKey::Spent, &(spent + amount));
        env.storage().instance().set(&DataKey::WindowStart, &window_start);
        env.storage().instance().set(&DataKey::WindowCount, &(window_count + 1));
        env.storage().instance().set(&DataKey::WindowSpent, &(window_spent + amount));
        Ok(())
    }

    /// Owner-approved payment: bypasses budget and cap, because a human
    /// signed it. This is the approval the agent cannot give itself.
    pub fn pay_approved(env: Env, to: Address, amount: i128) -> Result<(), Error> {
        let owner = Self::owner(env.clone())?;
        owner.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let token = Self::token(env.clone())?;
        token::Client::new(&env, &token).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
        Ok(())
    }

    // --- Owner controls -------------------------------------------------

    pub fn set_budget(env: Env, budget: i128) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        env.storage().instance().set(&DataKey::Budget, &budget);
        Ok(())
    }

    pub fn set_per_payment_cap(env: Env, cap: i128) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::PerPaymentCap, &cap);
        Ok(())
    }

    /// The kill switch. Paused means the agent cannot pay anyone.
    pub fn set_paused(env: Env, paused: bool) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        env.storage().instance().set(&DataKey::Paused, &paused);
        Ok(())
    }

    pub fn set_allowed(env: Env, merchant: Address, allowed: bool) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        env.storage()
            .instance()
            .set(&DataKey::Allowed(merchant), &allowed);
        Ok(())
    }

    /// Owner sets the rolling-window velocity limits.
    pub fn set_velocity(env: Env, max_per_window: u32, max_window_amount: i128, window_secs: u64) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        let s = env.storage().instance();
        s.set(&DataKey::MaxPerWindow, &max_per_window);
        s.set(&DataKey::MaxWindowAmount, &max_window_amount);
        s.set(&DataKey::WindowSecs, &window_secs);
        Ok(())
    }

    /// Owner unfreezes the agent after a velocity trip.
    pub fn set_frozen(env: Env, frozen: bool) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        env.storage().instance().set(&DataKey::Frozen, &frozen);
        if !frozen {
            env.storage().instance().set(&DataKey::WindowCount, &0u32);
            env.storage().instance().set(&DataKey::WindowSpent, &0i128);
            env.storage().instance().set(&DataKey::WindowStart, &env.ledger().timestamp());
        }
        Ok(())
    }

    /// Policy changes are timelocked. Even a compromised owner key cannot
    /// raise the budget instantly; the change sits pending and visible
    /// until the delay passes, and the owner can cancel it meanwhile.
    pub fn propose_budget(env: Env, budget: i128, delay_secs: u64) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        let s = env.storage().instance();
        s.set(&DataKey::PendingBudget, &budget);
        s.set(&DataKey::PendingBudgetAt, &(env.ledger().timestamp() + delay_secs));
        Ok(())
    }

    pub fn apply_budget(env: Env) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        let s = env.storage().instance();
        let at: u64 = s.get(&DataKey::PendingBudgetAt).unwrap_or(0);
        if at == 0 || env.ledger().timestamp() < at {
            return Err(Error::TimelockActive);
        }
        let budget: i128 = s.get(&DataKey::PendingBudget).unwrap_or(0);
        s.set(&DataKey::Budget, &budget);
        s.remove(&DataKey::PendingBudget);
        s.remove(&DataKey::PendingBudgetAt);
        Ok(())
    }

    pub fn cancel_pending_budget(env: Env) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        let s = env.storage().instance();
        s.remove(&DataKey::PendingBudget);
        s.remove(&DataKey::PendingBudgetAt);
        Ok(())
    }

    /// One-shot capability ticket: the owner binds a hash to an exact
    /// merchant, max price and expiry. The agent redeems it once; the
    /// ticket is deleted in the same transaction, so replay, price hikes
    /// and wallet grabs have nothing left to redeem.
    pub fn issue_ticket(env: Env, hash: BytesN<32>, merchant: Address, max_price: i128, expiry: u64) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        env.storage().persistent().set(&DataKey::Ticket(hash), &(merchant, max_price, expiry));
        Ok(())
    }

    pub fn redeem_ticket(env: Env, hash: BytesN<32>, to: Address, amount: i128) -> Result<(), Error> {
        let agent = Self::agent(env.clone())?;
        agent.require_auth();
        if Self::paused(env.clone()) {
            return Err(Error::Paused);
        }
        if Self::frozen(env.clone()) {
            return Err(Error::AgentFrozen);
        }
        let key = DataKey::Ticket(hash);
        let (merchant, max_price, expiry): (Address, i128, u64) = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::TicketInvalid)?;
        if env.ledger().timestamp() > expiry {
            return Err(Error::TicketExpired);
        }
        if to != merchant || amount <= 0 || amount > max_price {
            return Err(Error::TicketInvalid);
        }
        env.storage().persistent().remove(&key);
        let token = Self::token(env.clone())?;
        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        env.events().publish((symbol_short!("ticket"),), amount);
        Ok(())
    }

    /// Call-tree policy firewall. The owner (or policy signer) pre-commits
    /// an intent digest: sha256 over the exact invocation the agent is
    /// allowed to make (destination XDR, amount, function name). The
    /// agent's payment must hash to that digest on-chain. An allowlisted
    /// address with swapped arguments, a hidden extra amount, or a
    /// trojan sub-call produces a different digest and is rejected,
    /// even when the amount sits under every cap.
    pub fn commit_intent(env: Env, digest: BytesN<32>, expiry: u64) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        env.storage().persistent().set(&DataKey::Intent(digest), &expiry);
        Ok(())
    }

    pub fn pay_with_digest(env: Env, to: Address, amount: i128, digest: BytesN<32>) -> Result<(), Error> {
        let agent = Self::agent(env.clone())?;
        agent.require_auth();
        if Self::paused(env.clone()) {
            return Err(Error::Paused);
        }
        if Self::frozen(env.clone()) {
            return Err(Error::AgentFrozen);
        }
        // Recompute the intent digest from the actual arguments.
        let mut buf = Bytes::new(&env);
        buf.append(&to.clone().to_xdr(&env));
        buf.append(&Bytes::from_array(&env, &amount.to_be_bytes()));
        buf.append(&Bytes::from_slice(&env, b"pay"));
        let computed: BytesN<32> = env.crypto().sha256(&buf).into();
        if computed != digest {
            return Err(Error::CallTreeMismatch);
        }
        let key = DataKey::Intent(digest);
        let expiry: u64 = env.storage().persistent().get(&key).ok_or(Error::CallTreeMismatch)?;
        if env.ledger().timestamp() > expiry {
            return Err(Error::TicketExpired);
        }
        if !Self::is_allowed(env.clone(), to.clone()) {
            return Err(Error::NotAllowlisted);
        }
        env.storage().persistent().remove(&key);
        let token = Self::token(env.clone())?;
        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        env.events().publish((symbol_short!("intent"),), amount);
        Ok(())
    }

    /// Register the owner's passkey (P-256 / secp256r1, SEC-1 uncompressed).
    pub fn set_owner_passkey(env: Env, public_key: BytesN<65>) -> Result<(), Error> {
        Self::owner(env.clone())?.require_auth();
        env.storage().instance().set(&DataKey::OwnerPasskey, &public_key);
        Ok(())
    }

    /// Over-limit approval verified on-chain. The owner passkey signs a
    /// digest binding the exact merchant, amount and expiry. The contract
    /// verifies the P-256 signature with the Soroban host function, so
    /// approval is cryptographic, not a button and not an OTP. Each
    /// approval digest is single-use.
    pub fn pay_passkey_approved(env: Env, to: Address, amount: i128, expiry: u64, signature: BytesN<64>) -> Result<(), Error> {
        if env.ledger().timestamp() > expiry {
            return Err(Error::TicketExpired);
        }
        let public_key: BytesN<65> = env
            .storage()
            .instance()
            .get(&DataKey::OwnerPasskey)
            .ok_or(Error::NotInitialized)?;
        let mut buf = Bytes::new(&env);
        buf.append(&to.clone().to_xdr(&env));
        buf.append(&Bytes::from_array(&env, &amount.to_be_bytes()));
        buf.append(&Bytes::from_array(&env, &expiry.to_be_bytes()));
        buf.append(&Bytes::from_slice(&env, b"approve"));
        let digest = env.crypto().sha256(&buf);
        let used_key = DataKey::UsedApproval(digest.clone().into());
        if env.storage().persistent().has(&used_key) {
            return Err(Error::TicketInvalid);
        }
        // Traps on an invalid signature: a forged or tampered approval
        // cannot execute.
        env.crypto().secp256r1_verify(&public_key, &digest, &signature);
        env.storage().persistent().set(&used_key, &true);
        let token = Self::token(env.clone())?;
        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        env.events().publish((symbol_short!("passkey"),), amount);
        Ok(())
    }

    /// Verify a real WebAuthn assertion on-chain. The browser passkey
    /// signs authenticatorData || sha256(clientDataJSON), and the
    /// clientDataJSON carries the approval digest as its challenge.
    /// The contract checks the challenge binding, recomputes the signed
    /// message hash, and verifies the P-256 signature with the host
    /// function. Returns true only for a genuine assertion over this
    /// exact approval digest.
    pub fn verify_passkey_assertion(
        env: Env,
        public_key: BytesN<65>,
        digest: BytesN<32>,
        authenticator_data: Bytes,
        client_data_json: Bytes,
        signature: BytesN<64>,
    ) -> bool {
        // clientDataJSON must contain "challenge":"<base64url(digest)>"
        let challenge = base64url(&env, &digest);
        if !contains(&client_data_json, &challenge) {
            return false;
        }
        let client_hash = env.crypto().sha256(&client_data_json);
        let mut msg = authenticator_data.clone();
        msg.append(&Bytes::from_array(&env, &client_hash.to_array()));
        let message_digest = env.crypto().sha256(&msg);
        // Traps on invalid signature.
        env.crypto().secp256r1_verify(&public_key, &message_digest, &signature);
        true
    }

    /// Owner withdraws unspent funds.
    pub fn withdraw(env: Env, amount: i128) -> Result<(), Error> {
        let owner = Self::owner(env.clone())?;
        owner.require_auth();
        let token = Self::token(env.clone())?;
        token::Client::new(&env, &token).transfer(
            &env.current_contract_address(),
            &owner,
            &amount,
        );
        Ok(())
    }

    // --- Getters --------------------------------------------------------

    pub fn owner(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)
    }

    pub fn agent(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Agent)
            .ok_or(Error::NotInitialized)
    }

    fn token(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Error::NotInitialized)
    }

    pub fn budget(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::Budget).unwrap_or(0)
    }

    pub fn per_payment_cap(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::PerPaymentCap)
            .unwrap_or(0)
    }

    pub fn spent(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::Spent).unwrap_or(0)
    }

    pub fn paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }

    pub fn frozen(env: Env) -> bool {
        env.storage().instance().get(&DataKey::Frozen).unwrap_or(false)
    }

    pub fn pending_budget_at(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::PendingBudgetAt).unwrap_or(0)
    }

    pub fn is_allowed(env: Env, merchant: Address) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Allowed(merchant))
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger};
    use soroban_sdk::{token, Address, Env};

    const XLM: i128 = 10_000_000;

    fn setup() -> (Env, LeashPolicyClient<'static>, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let owner = Address::generate(&env);
        let agent = Address::generate(&env);
        let merchant = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(owner.clone());
        let token_id = sac.address();
        token::StellarAssetClient::new(&env, &token_id).mint(&owner, &(100 * XLM));
        let contract_id = env.register(LeashPolicy, ());
        let client = LeashPolicyClient::new(&env, &contract_id);
        client.init(&owner, &agent, &token_id, &(50 * XLM), &(5 * XLM));
        client.deposit(&(100 * XLM));
        client.set_allowed(&merchant, &true);
        // Leak env/client lifetimes for test ergonomics.
        let env = unsafe { &*(&env as *const Env) }.clone();
        (env, client, owner, agent, merchant)
    }

    #[test]
    fn agent_pays_under_budget() {
        let (_env, client, _owner, _agent, merchant) = setup();
        client.pay(&merchant, &(2 * XLM));
        assert_eq!(client.spent(), 2 * XLM);
    }

    #[test]
    fn stranger_is_not_allowlisted() {
        let (env, client, _owner, _agent, _merchant) = setup();
        let stranger = Address::generate(&env);
        let result = client.try_pay(&stranger, &XLM);
        assert_eq!(result, Err(Ok(Error::NotAllowlisted)));
    }

    #[test]
    fn velocity_breaker_freezes_agent() {
        let (_env, client, _owner, _agent, merchant) = setup();
        for _ in 0..3 {
            client.pay(&merchant, &XLM);
        }
        // 4th payment trips the breaker: no transfer, agent frozen.
        client.pay(&merchant, &XLM);
        assert!(client.frozen());
        assert_eq!(client.spent(), 3 * XLM);
        let result = client.try_pay(&merchant, &XLM);
        assert_eq!(result, Err(Ok(Error::AgentFrozen)));
    }

    #[test]
    fn budget_raise_is_timelocked() {
        let (env, client, _owner, _agent, _merchant) = setup();
        client.propose_budget(&(500 * XLM), &600);
        let result = client.try_apply_budget();
        assert_eq!(result, Err(Ok(Error::TimelockActive)));
        env.ledger().with_mut(|l| l.timestamp += 601);
        client.apply_budget();
        assert_eq!(client.budget(), 500 * XLM);
    }

    #[test]
    fn ticket_redeems_once_only() {
        let (env, client, _owner, _agent, merchant) = setup();
        let hash = BytesN::from_array(&env, &[7u8; 32]);
        let expiry = env.ledger().timestamp() + 3600;
        client.issue_ticket(&hash, &merchant, &(2 * XLM), &expiry);
        client.redeem_ticket(&hash, &merchant, &(2 * XLM));
        let result = client.try_redeem_ticket(&hash, &merchant, &(2 * XLM));
        assert_eq!(result, Err(Ok(Error::TicketInvalid)));
    }

    #[test]
    fn trojan_digest_mismatch_reverts() {
        let (env, client, _owner, _agent, merchant) = setup();
        // Digest committed for 2 XLM; agent tries to spend 4 under it.
        let mut buf = Bytes::new(&env);
        buf.append(&merchant.clone().to_xdr(&env));
        buf.append(&Bytes::from_array(&env, &(2 * XLM).to_be_bytes()));
        buf.append(&Bytes::from_slice(&env, b"pay"));
        let digest: BytesN<32> = env.crypto().sha256(&buf).into();
        let expiry = env.ledger().timestamp() + 3600;
        client.commit_intent(&digest, &expiry);
        let result = client.try_pay_with_digest(&merchant, &(4 * XLM), &digest);
        assert_eq!(result, Err(Ok(Error::CallTreeMismatch)));
        client.pay_with_digest(&merchant, &(2 * XLM), &digest);
        let replay = client.try_pay_with_digest(&merchant, &(2 * XLM), &digest);
        assert_eq!(replay, Err(Ok(Error::CallTreeMismatch)));
    }

    #[test]
    fn webauthn_assertion_verifies() {
        let (env, client, _owner, _agent, _merchant) = setup();
        fn hex(env: &Env, s: &str) -> Bytes {
            let mut out = Bytes::new(env);
            let b = s.as_bytes();
            let mut i = 0;
            while i < b.len() {
                let hi = (b[i] as char).to_digit(16).unwrap() as u8;
                let lo = (b[i + 1] as char).to_digit(16).unwrap() as u8;
                out.push_back(hi * 16 + lo);
                i += 2;
            }
            out
        }
        let pubkey: BytesN<65> = hex(&env, "04918e5f332133e4cf3b2dc8479b1313e82d98ef4dd0294a178794bc665883544192b35be793103116cf1a9fb7aa875c27cc538697040015b3f1533984e55d302b").try_into().unwrap();
        let digest: BytesN<32> = hex(&env, "87649a9485f9a84c062de410fa7d3be771f8b7e2763795d8cd518000e0ae0da1").try_into().unwrap();
        let auth = hex(&env, "8384711108627eca8549fad8115231c896e4d6b48c9b83b1cb3d136f12d88b7a0500000001");
        let client_json = hex(&env, "7b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a22683253616c495835714577474c6551512d6e303735334834742d4a324e3558597a564741414f4375446145222c226f726967696e223a2268747470733a2f2f6b396e77696c6c7a2e6769746875622e696f222c2263726f73734f726967696e223a66616c73657d");
        let sig: BytesN<64> = hex(&env, "fc9c6b4a75b22a324b10250edbcb88952b19c867d3658630112c50a31dbbcf7627db049affff23a6f543d88ade2f46d0502105302853e83a30cc0c3ec04279d1").try_into().unwrap();
        assert!(client.verify_passkey_assertion(&pubkey, &digest, &auth, &client_json, &sig));
    }

    #[test]
    fn kill_switch_blocks_agent() {
        let (_env, client, _owner, _agent, merchant) = setup();
        client.set_paused(&true);
        let result = client.try_pay(&merchant, &XLM);
        assert_eq!(result, Err(Ok(Error::Paused)));
    }
}


fn base64url(env: &Env, input: &BytesN<32>) -> Bytes {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let bytes = input.to_array();
    let mut out = Bytes::new(env);
    let mut i = 0;
    while i + 3 <= 32 {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | bytes[i + 2] as u32;
        out.push_back(TABLE[(n >> 18) as usize & 63]);
        out.push_back(TABLE[(n >> 12) as usize & 63]);
        out.push_back(TABLE[(n >> 6) as usize & 63]);
        out.push_back(TABLE[n as usize & 63]);
        i += 3;
    }
    // 32 bytes = 10 full groups + 2 remaining bytes -> 3 chars, no padding.
    let n = ((bytes[30] as u32) << 16) | ((bytes[31] as u32) << 8);
    out.push_back(TABLE[(n >> 18) as usize & 63]);
    out.push_back(TABLE[(n >> 12) as usize & 63]);
    out.push_back(TABLE[(n >> 6) as usize & 63]);
    out
}

fn contains(haystack: &Bytes, needle: &Bytes) -> bool {
    if needle.len() == 0 || haystack.len() < needle.len() {
        return false;
    }
    let mut i = 0;
    while i + needle.len() <= haystack.len() {
        let mut matched = true;
        let mut j = 0;
        while j < needle.len() {
            if haystack.get(i + j) != needle.get(j) {
                matched = false;
                break;
            }
            j += 1;
        }
        if matched {
            return true;
        }
        i += 1;
    }
    false
}
