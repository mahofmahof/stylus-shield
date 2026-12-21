import Init

/-! Natural-number model of quantity accounting. The Rust engine rejects
    aggregates outside u128. These proofs do not model WASM, Keccak, or token transfers. -/
namespace StylusShield

structure Allocation where
  amount : Nat
  filled : Nat

def escrowed (xs : List Allocation) : Nat := (xs.map Allocation.amount).sum
def cleared (xs : List Allocation) : Nat := (xs.map Allocation.filled).sum
def refunded (xs : List Allocation) : Nat := (xs.map fun x => x.amount - x.filled).sum

theorem batch_conservation (xs : List Allocation)
    (bounded : ∀ x ∈ xs, x.filled ≤ x.amount) :
    cleared xs + refunded xs = escrowed xs ∧ cleared xs + refunded xs ≤ escrowed xs := by
  suffices h : cleared xs + refunded xs = escrowed xs from ⟨h, Nat.le_of_eq h⟩
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    have head := bounded x (by simp)
    have tail := ih (fun y hy => bounded y (by simp [hy]))
    simp only [cleared, refunded, escrowed, List.map_cons, List.sum_cons] at *
    omega

def proRata (amount available totalDemand : Nat) : Nat :=
  amount * available / totalDemand

theorem pro_rata_bounded (amount available totalDemand : Nat)
    (_positive : 0 < totalDemand) (h : available ≤ totalDemand) :
    proRata amount available totalDemand ≤ amount := by
  apply Nat.div_le_of_le_mul
  rw [Nat.mul_comm totalDemand amount]
  exact Nat.mul_le_mul_left amount h

-- Keep the denominator fixed across the induction. Each floor loses, never
-- creates, numerator units; then divide the common scaled inequality.
private theorem pro_rata_scaled (xs : List Nat) (available denominator : Nat) :
    ((xs.map (fun x => proRata x available denominator)).sum) * denominator
      ≤ xs.sum * available := by
  induction xs with
  | nil => simp
  | cons x xs ih =>
    simp only [List.map_cons, List.sum_cons, Nat.add_mul]
    exact Nat.add_le_add (Nat.div_mul_le_self (x * available) denominator) ih

theorem pro_rata_sum_conservation (xs : List Nat) (available : Nat)
    (positive : 0 < xs.sum) :
    (xs.map (fun x => proRata x available xs.sum)).sum ≤ available := by
  apply Nat.le_of_mul_le_mul_right _ positive
  rw [Nat.mul_comm available xs.sum]
  exact pro_rata_scaled xs available xs.sum

inductive Side where
  | buy | sell
  deriving DecidableEq

structure IntentOrder where
  side : Side
  amount : Nat
  limitPrice : Nat

def demandAt (price : Nat) (o : IntentOrder) : Nat :=
  if o.side = .buy ∧ price ≤ o.limitPrice then o.amount else 0

def supplyAt (price : Nat) (o : IntentOrder) : Nat :=
  if o.side = .sell ∧ o.limitPrice ≤ price then o.amount else 0

private theorem sum_map_le {α : Type} (xs : List α) (f g : α → Nat)
    (h : ∀ x, f x ≤ g x) : (xs.map f).sum ≤ (xs.map g).sum := by
  induction xs with
  | nil => exact Nat.le_refl 0
  | cons x xs ih => exact Nat.add_le_add (h x) ih

theorem uniform_price_demand_antitone (xs : List IntentOrder) (low high : Nat)
    (h : low ≤ high) : (xs.map (demandAt high)).sum ≤ (xs.map (demandAt low)).sum := by
  apply sum_map_le
  intro o
  by_cases eligible : o.side = .buy ∧ high ≤ o.limitPrice
  · have lowEligible := And.intro eligible.1 (Nat.le_trans h eligible.2)
    simp [demandAt, eligible, lowEligible]
  · simp [demandAt, eligible]

theorem uniform_price_supply_monotone (xs : List IntentOrder) (low high : Nat)
    (h : low ≤ high) : (xs.map (supplyAt low)).sum ≤ (xs.map (supplyAt high)).sum := by
  apply sum_map_le
  intro o
  by_cases eligible : o.side = .sell ∧ o.limitPrice ≤ low
  · have highEligible := And.intro eligible.1 (Nat.le_trans eligible.2 h)
    simp [supplyAt, eligible, highEligible]
  · simp [supplyAt, eligible]

-- One commitment's lifecycle within an aggregate vault. `paid` tracks
-- cumulative outflow, not spendable vault balance. A claim represents release
-- of the reserved deposit after external settlement authorization.
inductive Phase where
  | unrevealed | revealed | claimed | cancelled
  deriving DecidableEq

structure Intent where
  phase : Phase
  deposit : Nat
  expiry : Nat

structure Vault where
  locked : Nat
  paid : Nat

structure Transition where
  intent : Intent
  vault : Vault
  payout : Nat

def release (i : Intent) (v : Vault) (terminal : Phase) : Transition :=
  ⟨{ i with phase := terminal }, ⟨v.locked - i.deposit, v.paid + i.deposit⟩, i.deposit⟩

def claim (i : Intent) (v : Vault) : Option Transition :=
  if i.phase = .revealed ∧ i.deposit ≤ v.locked then some (release i v .claimed) else none

def cancel (i : Intent) (v : Vault) (now : Nat) : Option Transition :=
  if i.phase = .unrevealed ∧ i.expiry ≤ now ∧ i.deposit ≤ v.locked
  then some (release i v .cancelled) else none

theorem zero_double_claim (i : Intent) (v : Vault) (h : i.phase = .claimed) :
    claim i v = none := by
  simp [claim, h]

theorem claim_replay (i : Intent) (v : Vault) (t : Transition) (h : claim i v = some t) :
    claim t.intent t.vault = none := by
  unfold claim at h
  split at h
  · cases h
    exact zero_double_claim _ _ rfl
  · contradiction

theorem cancel_after_expiry_safe (i : Intent) (v : Vault) (now : Nat)
    (unrevealed : i.phase = .unrevealed) (expired : i.expiry ≤ now)
    (funded : i.deposit ≤ v.locked) :
    ∃ t, cancel i v now = some t ∧ t.payout = i.deposit ∧
      t.vault.locked + t.vault.paid = v.locked + v.paid ∧
      cancel t.intent t.vault now = none ∧ claim t.intent t.vault = none := by
  refine ⟨release i v .cancelled, ?_, rfl, ?_, ?_, ?_⟩
  · simp [cancel, unrevealed, expired, funded]
  · simp only [release]
    omega
  · simp [cancel, release]
  · simp [claim, release]

end StylusShield

#print axioms StylusShield.batch_conservation
#print axioms StylusShield.pro_rata_bounded
#print axioms StylusShield.pro_rata_sum_conservation
#print axioms StylusShield.uniform_price_demand_antitone
#print axioms StylusShield.uniform_price_supply_monotone
#print axioms StylusShield.zero_double_claim
#print axioms StylusShield.claim_replay
#print axioms StylusShield.cancel_after_expiry_safe
