#![no_std]
//! Leash policy vault: agent payments on Stellar, enforced by the chain.
//!
//! The owner deposits funds and sets the rules (session budget, per-payment
//! cap, merchant allowlist, kill switch). The agent can call `pay`, but the
//! contract — not a web page — decides whether the payment is allowed.
//! Over-limit payments require the owner's own authorization via
//! `pay_approved`. Even a stolen agent key is capped by this contract.

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, token, Address, Env};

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

    pub fn is_allowed(env: Env, merchant: Address) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Allowed(merchant))
            .unwrap_or(false)
    }
}
