//! Dependency-free Stylus batch-auction engine. Build the contract with
//! `cargo build --offline --release --target wasm32v1-none`.
//!
//! On-chain ABI (Solidity notation; failures revert with empty data):
//! ```solidity
//! struct IntentOrder { bool isBuy; uint128 amount; uint128 limitPrice; }
//! struct OrderSettlement { uint128 filled; uint128 refunded; }
//! function computeCommitment(address trader, uint64 batchId, bool isBuy,
//!     uint128 amount, uint128 limitPrice, bytes32 salt) external view returns (bytes32);
//! function verifyCommitment(bytes32 commitment, address trader, uint64 batchId,
//!     bool isBuy, uint128 amount, uint128 limitPrice, bytes32 salt) external view returns (bool);
//! function clearBatch(IntentOrder[] calldata orders) external view returns (
//!     uint128 clearingPrice, uint128 matchedVolume, uint128 totalCleared,
//!     uint128 totalRefunded, OrderSettlement[] memory settlements);
//! function computeSettlement(IntentOrder calldata order, uint128 clearingPrice,
//!     uint128 fillRatioWad) external view returns (OrderSettlement memory);
//! ```
//! The on-chain dispatcher accepts canonical ABI and at most 256 orders. It
//! holds no state, rejects ETH, and does not custody or transfer tokens.
#![cfg_attr(target_arch = "wasm32", no_std)]

extern crate alloc;
use alloc::vec::Vec;

pub const WAD: u128 = 1_000_000_000_000_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClearingError {
    DivisionByZero,
    Overflow,
    InvalidFillRatio,
    InvalidAbi,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IntentOrder {
    pub is_buy: bool,
    /// Escrowed quantity units, on the same scale for both sides.
    pub amount: u128,
    /// WAD-scaled limit price.
    pub limit_price: u128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrderSettlement {
    pub filled: u128,
    pub refunded: u128,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchClearingResult {
    /// Zero if there is no trade; a matched batch can also trade at zero.
    pub clearing_price: u128,
    /// Executed quantity on *one* side of the auction.
    pub matched_volume: u128,
    /// Executed quantity across *both* sides (twice `matched_volume`).
    pub total_cleared: u128,
    pub total_refunded: u128,
    /// One settlement per input order, in input order.
    pub settlements: Vec<OrderSettlement>,
}

// Multiply into two u128 words using four 64×64 products. The middle sum
// fits in 66 bits; the upper sum is the high half of the mathematical product.
fn wide_mul(a: u128, b: u128) -> (u128, u128) {
    const MASK: u128 = u64::MAX as u128;
    let p00 = (a & MASK) * (b & MASK);
    let p01 = (a & MASK) * (b >> 64);
    let p10 = (a >> 64) * (b & MASK);
    let p11 = (a >> 64) * (b >> 64);
    let middle = (p00 >> 64) + (p01 & MASK) + (p10 & MASK);
    let hi = p11 + (p01 >> 64) + (p10 >> 64) + (middle >> 64);
    (hi, ((middle & MASK) << 64) | (p00 & MASK))
}

fn mul_div_rem(a: u128, b: u128, d: u128) -> Result<(u128, u128), ClearingError> {
    if d == 0 {
        return Err(ClearingError::DivisionByZero);
    }
    if let Some(p) = a.checked_mul(b) {
        return Ok((p / d, p % d));
    }
    let (mut r, lo) = wide_mul(a, b);
    if r >= d {
        return Err(ClearingError::Overflow);
    }
    let mut q = 0;
    for bit in (0..128).rev() {
        // Shift a 129-bit intermediate, tracking the extra bit separately.
        // If subtracting d, the true difference is < d and fits in 128 bits.
        let carry = (r >> 127) != 0;
        r = (r << 1) | ((lo >> bit) & 1);
        if carry || r >= d {
            r = r.wrapping_sub(d);
            q |= 1 << bit;
        }
    }
    Ok((q, r))
}

/// Floor(a × b / denominator), with a full 256-bit product.
pub fn mul_div_down(a: u128, b: u128, denominator: u128) -> Result<u128, ClearingError> {
    mul_div_rem(a, b, denominator).map(|(q, _)| q)
}

/// Ceil(a × b / denominator), rejecting an unrepresentable rounded quotient.
pub fn mul_div_up(a: u128, b: u128, denominator: u128) -> Result<u128, ClearingError> {
    let (q, r) = mul_div_rem(a, b, denominator)?;
    q.checked_add(u128::from(r != 0))
        .ok_or(ClearingError::Overflow)
}

fn keccak_f1600(s: &mut [u64; 25]) {
    const RC: [u64; 24] = [
        0x0000000000000001,
        0x0000000000008082,
        0x800000000000808a,
        0x8000000080008000,
        0x000000000000808b,
        0x0000000080000001,
        0x8000000080008081,
        0x8000000000008009,
        0x000000000000008a,
        0x0000000000000088,
        0x0000000080008009,
        0x000000008000000a,
        0x000000008000808b,
        0x800000000000008b,
        0x8000000000008089,
        0x8000000000008003,
        0x8000000000008002,
        0x8000000000000080,
        0x000000000000800a,
        0x800000008000000a,
        0x8000000080008081,
        0x8000000000008080,
        0x0000000080000001,
        0x8000000080008008,
    ];
    const ROT: [u32; 25] = [
        0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56,
        14,
    ];
    for rc in RC {
        let mut c = [0; 5];
        for x in 0..5 {
            c[x] = s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20];
        }
        let mut b = [0; 25];
        for x in 0..5 {
            let d = c[(x + 4) % 5] ^ c[(x + 1) % 5].rotate_left(1);
            for y in 0..5 {
                let i = x + 5 * y;
                b[y + 5 * ((2 * x + 3 * y) % 5)] = (s[i] ^ d).rotate_left(ROT[i]);
            }
        }
        for y in 0..5 {
            for x in 0..5 {
                s[x + 5 * y] = b[x + 5 * y] ^ (!b[(x + 1) % 5 + 5 * y] & b[(x + 2) % 5 + 5 * y]);
            }
        }
        s[0] ^= rc;
    }
}

/// Ethereum Keccak-256, not FIPS SHA3-256 (domain suffix 0x01, not 0x06).
pub fn keccak256(input: &[u8]) -> [u8; 32] {
    const RATE: usize = 136;
    let mut s = [0; 25];
    let mut chunks = input.chunks_exact(RATE);
    for block in &mut chunks {
        for (lane, bytes) in s.iter_mut().zip(block.chunks_exact(8)) {
            *lane ^= u64::from_le_bytes(bytes.try_into().unwrap());
        }
        keccak_f1600(&mut s);
    }
    let tail = chunks.remainder();
    let mut block = [0; RATE];
    block[..tail.len()].copy_from_slice(tail);
    block[tail.len()] = 0x01;
    block[RATE - 1] |= 0x80;
    for (lane, bytes) in s.iter_mut().zip(block.chunks_exact(8)) {
        *lane ^= u64::from_le_bytes(bytes.try_into().unwrap());
    }
    keccak_f1600(&mut s);
    let mut out = [0; 32];
    for (bytes, lane) in out.chunks_exact_mut(8).zip(s) {
        bytes.copy_from_slice(&lane.to_le_bytes());
    }
    out
}

/// `keccak256(abi.encode(address,uint64,bool,uint128,uint128,bytes32))`.
/// The 192-byte preimage has six consecutive 32-byte words, with no selector,
/// offset, or length prefix. The address is right-aligned after 12 zero bytes;
/// integers are unsigned big-endian, left-padded with zeros; bool is word 0 or
/// 1; salt occupies its entire word unchanged. This is not `abi.encodePacked`.
/// This format contains neither a chain ID nor a verifying contract address;
/// callers must enforce commitment lifecycle and replay scope separately.
pub fn compute_commitment(
    trader: [u8; 20],
    batch_id: u64,
    is_buy: bool,
    amount: u128,
    limit_price: u128,
    salt: [u8; 32],
) -> [u8; 32] {
    let mut preimage = [0; 192];
    preimage[12..32].copy_from_slice(&trader);
    preimage[56..64].copy_from_slice(&batch_id.to_be_bytes());
    preimage[95] = u8::from(is_buy);
    preimage[112..128].copy_from_slice(&amount.to_be_bytes());
    preimage[144..160].copy_from_slice(&limit_price.to_be_bytes());
    preimage[160..].copy_from_slice(&salt);
    keccak256(&preimage)
}

pub fn verify_commitment(
    commitment: [u8; 32],
    trader: [u8; 20],
    batch_id: u64,
    is_buy: bool,
    amount: u128,
    limit_price: u128,
    salt: [u8; 32],
) -> bool {
    commitment == compute_commitment(trader, batch_id, is_buy, amount, limit_price, salt)
}

impl IntentOrder {
    fn eligible(self, price: u128) -> bool {
        if self.is_buy {
            price <= self.limit_price
        } else {
            price >= self.limit_price
        }
    }
}

/// Floor a single eligible order's WAD-scaled allocation. Batch clearing uses
/// exact rational weights instead, then distributes leftover whole units.
pub fn compute_settlement(
    order: &IntentOrder,
    clearing_price: u128,
    fill_ratio_wad: u128,
) -> Result<OrderSettlement, ClearingError> {
    if fill_ratio_wad > WAD {
        return Err(ClearingError::InvalidFillRatio);
    }
    let filled = if order.eligible(clearing_price) {
        mul_div_down(order.amount, fill_ratio_wad, WAD)?
    } else {
        0
    };
    Ok(OrderSettlement {
        filled,
        refunded: order.amount - filled,
    })
}

/// Maximize `min(eligible buy demand, eligible sell supply)` with inclusive
/// limits, breaking positive-volume ties at the lowest limit submitted by an
/// order with nonzero quantity. Between consecutive limits no additional volume is
/// possible compared with the lower endpoint. Pro-rate across all eligible
/// orders on the oversubscribed side (no price priority within that side).
/// Distribute leftover units by descending fractional remainder, ties by
/// input index. Zero-quantity orders do not affect discovery or allocation.
/// Returns `Overflow` if the sum of all escrowed quantities is not a u128.
pub fn clear_batch(orders: &[IntentOrder]) -> Result<BatchClearingResult, ClearingError> {
    let (mut escrowed, mut demand, mut supply) = (0u128, 0, 0);
    let mut sorted = Vec::with_capacity(orders.len());
    for (i, o) in orders.iter().enumerate() {
        escrowed = escrowed
            .checked_add(o.amount)
            .ok_or(ClearingError::Overflow)?;
        if o.is_buy {
            demand += o.amount; // Subtotal is bounded by checked escrow.
        }
        if o.amount != 0 {
            sorted.push(i);
        }
    }
    sorted.sort_unstable_by_key(|&i| orders[i].limit_price);
    let (mut price, mut volume, mut best_demand, mut best_supply) = (0, 0, 0, 0);
    let mut start = 0;
    while start < sorted.len() {
        let p = orders[sorted[start]].limit_price;
        let mut end = start;
        let mut buys_at_p = 0;
        while end < sorted.len() && orders[sorted[end]].limit_price == p {
            let o = orders[sorted[end]];
            if o.is_buy {
                buys_at_p += o.amount;
            } else {
                supply += o.amount;
            }
            end += 1;
        }
        let v = demand.min(supply);
        if v > volume {
            (price, volume, best_demand, best_supply) = (p, v, demand, supply);
        }
        demand -= buys_at_p;
        start = end;
    }

    let mut settlements: Vec<_> = orders
        .iter()
        .map(|o| OrderSettlement {
            filled: 0,
            refunded: o.amount,
        })
        .collect();
    if volume != 0 {
        let mut remainders = if best_demand != best_supply {
            Vec::with_capacity(orders.len())
        } else {
            Vec::new()
        };
        let mut base_long_total = 0;
        for (i, o) in orders.iter().enumerate() {
            if o.amount == 0 || !o.eligible(price) {
                continue;
            }
            let side_total = if o.is_buy { best_demand } else { best_supply };
            let filled = if side_total == volume {
                o.amount
            } else {
                let (q, r) = mul_div_rem(o.amount, volume, side_total)?;
                base_long_total += q;
                if r != 0 {
                    remainders.push((r, i));
                }
                q
            };
            settlements[i] = OrderSettlement {
                filled,
                refunded: o.amount - filled,
            };
        }
        if best_demand != best_supply {
            remainders.sort_unstable_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
            // Leftover units equal the sum of fractional remainders. Each
            // nonzero fraction is < 1 and its floor was strictly below amount.
            let mut leftover = volume - base_long_total;
            for (_, i) in remainders {
                if leftover == 0 {
                    break;
                }
                settlements[i].filled += 1;
                settlements[i].refunded -= 1;
                leftover -= 1;
            }
            debug_assert_eq!(leftover, 0);
        }
    }
    let total_cleared = 2 * volume; // 2 × min(demand, supply) ≤ escrowed.
    Ok(BatchClearingResult {
        clearing_price: price,
        matched_volume: volume,
        total_cleared,
        total_refunded: escrowed - total_cleared,
        settlements,
    })
}

const WORD: usize = 32;

fn push_word(out: &mut Vec<u8>, n: u128) {
    out.extend_from_slice(&[0; 16]);
    out.extend_from_slice(&n.to_be_bytes());
}

fn read_uint(word: &[u8]) -> Result<u128, ClearingError> {
    if word.len() != WORD || word[..16] != [0; 16] {
        return Err(ClearingError::InvalidAbi);
    }
    Ok(u128::from_be_bytes(word[16..].try_into().unwrap()))
}

/// Solidity `abi.encode(clearingPrice, matchedVolume, totalCleared,
/// totalRefunded, settlements)`; not wrapped in an outer dynamic struct.
/// Four uint128 words, an offset word (0xa0), and at that offset the array
/// length followed by inline `(uint128 filled, uint128 refunded)` pairs.
pub fn encode_stylus_clearing_result(result: &BatchClearingResult) -> Vec<u8> {
    let mut out = Vec::with_capacity(192 + result.settlements.len() * 64);
    for n in [
        result.clearing_price,
        result.matched_volume,
        result.total_cleared,
        result.total_refunded,
        160,
        result.settlements.len() as u128,
    ] {
        push_word(&mut out, n);
    }
    for s in &result.settlements {
        push_word(&mut out, s.filled);
        push_word(&mut out, s.refunded);
    }
    out
}

/// Decode canonical ABI without accepting trailing bytes, out-of-range words,
/// or truncated arrays. This checks layout, not the economic validity of an
/// untrusted result (which would require the original orders).
pub fn decode_stylus_clearing_result(data: &[u8]) -> Result<BatchClearingResult, ClearingError> {
    if data.len() < 192 || read_uint(&data[128..160])? != 160 {
        return Err(ClearingError::InvalidAbi);
    }
    let rows = &data[192..];
    if rows.len() % 64 != 0 || read_uint(&data[160..192])? != (rows.len() / 64) as u128 {
        return Err(ClearingError::InvalidAbi);
    }
    Ok(BatchClearingResult {
        clearing_price: read_uint(&data[..32])?,
        matched_volume: read_uint(&data[32..64])?,
        total_cleared: read_uint(&data[64..96])?,
        total_refunded: read_uint(&data[96..128])?,
        settlements: rows
            .chunks_exact(64)
            .map(|row| {
                Ok(OrderSettlement {
                    filled: read_uint(&row[..32])?,
                    refunded: read_uint(&row[32..])?,
                })
            })
            .collect::<Result<_, ClearingError>>()?,
    })
}

#[cfg(any(test, target_arch = "wasm32"))]
mod abi {
    use super::*;

    const COMPUTE: [u8; 4] = [0xf6, 0x14, 0x78, 0x05];
    const VERIFY: [u8; 4] = [0x67, 0xdc, 0xc6, 0x26];
    const CLEAR: [u8; 4] = [0xa0, 0xa9, 0x31, 0xf0];
    const SETTLE: [u8; 4] = [0xc9, 0xad, 0xde, 0x2b];
    const MAX_ORDERS: usize = 256;
    pub(super) const MAX_CALLDATA: usize = 4 + 64 + MAX_ORDERS * 96;

    fn read_bool(word: &[u8]) -> Result<bool, ClearingError> {
        match read_uint(word)? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(ClearingError::InvalidAbi),
        }
    }

    fn read_order(words: &[u8]) -> Result<IntentOrder, ClearingError> {
        Ok(IntentOrder {
            is_buy: read_bool(&words[..32])?,
            amount: read_uint(&words[32..64])?,
            limit_price: read_uint(&words[64..96])?,
        })
    }

    pub(super) fn dispatch(call: &[u8]) -> Result<Vec<u8>, ClearingError> {
        if !(4..=MAX_CALLDATA).contains(&call.len()) {
            return Err(ClearingError::InvalidAbi);
        }
        let selector: [u8; 4] = call[..4].try_into().unwrap();
        let args = &call[4..];
        match selector {
            COMPUTE | VERIFY => {
                let (commitment, fields) = if selector == VERIFY && args.len() == 224 {
                    (
                        Some(<[u8; 32]>::try_from(&args[..32]).unwrap()),
                        &args[32..],
                    )
                } else if selector == COMPUTE && args.len() == 192 {
                    (None, args)
                } else {
                    return Err(ClearingError::InvalidAbi);
                };
                if fields[..12] != [0; 12] {
                    return Err(ClearingError::InvalidAbi);
                }
                let trader = fields[12..32].try_into().unwrap();
                let batch_id = u64::try_from(read_uint(&fields[32..64])?)
                    .map_err(|_| ClearingError::InvalidAbi)?;
                let buy = read_bool(&fields[64..96])?;
                let amount = read_uint(&fields[96..128])?;
                let limit = read_uint(&fields[128..160])?;
                let salt = fields[160..].try_into().unwrap();
                if let Some(commitment) = commitment {
                    let mut out = Vec::with_capacity(32);
                    push_word(
                        &mut out,
                        u128::from(verify_commitment(
                            commitment, trader, batch_id, buy, amount, limit, salt,
                        )),
                    );
                    Ok(out)
                } else {
                    Ok(compute_commitment(trader, batch_id, buy, amount, limit, salt).to_vec())
                }
            }
            CLEAR if args.len() >= 64 && read_uint(&args[..32])? == 32 => {
                let rows = &args[64..];
                let n = rows.len() / 96;
                if rows.len() % 96 != 0 || n > MAX_ORDERS || read_uint(&args[32..64])? != n as u128
                {
                    return Err(ClearingError::InvalidAbi);
                }
                let mut orders = Vec::with_capacity(n);
                for row in rows.chunks_exact(96) {
                    orders.push(read_order(row)?);
                }
                Ok(encode_stylus_clearing_result(&clear_batch(&orders)?))
            }
            SETTLE if args.len() == 160 => {
                let s = compute_settlement(
                    &read_order(&args[..96])?,
                    read_uint(&args[96..128])?,
                    read_uint(&args[128..160])?,
                )?;
                let mut out = Vec::with_capacity(64);
                push_word(&mut out, s.filled);
                push_word(&mut out, s.refunded);
                Ok(out)
            }
            _ => Err(ClearingError::InvalidAbi),
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod stylus_wasm {
    use super::*;
    use alloc::vec;
    use core::{
        alloc::{GlobalAlloc, Layout},
        ptr::addr_of_mut,
    };

    // The dispatcher neither calls other contracts nor shares memory with any
    // threads. Every invocation drops its owned buffers before the next reset.
    // The calldata/order caps bound all allocations, including Vec growth, to
    // below the size of this fixed arena. No WASM memory growth is needed.
    const ARENA_SIZE: usize = 128 * 1024;
    static mut ARENA: [u8; ARENA_SIZE] = [0; ARENA_SIZE];
    static mut NEXT: usize = 0;

    struct Arena;
    unsafe impl GlobalAlloc for Arena {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            let base = addr_of_mut!(ARENA).cast::<u8>();
            let padding = base.add(NEXT).align_offset(layout.align());
            let Some(start) = NEXT.checked_add(padding) else {
                return core::ptr::null_mut();
            };
            let Some(end) = start.checked_add(layout.size()) else {
                return core::ptr::null_mut();
            };
            if end > ARENA_SIZE {
                return core::ptr::null_mut();
            }
            NEXT = end;
            base.add(start)
        }
        unsafe fn dealloc(&self, _: *mut u8, _: Layout) {}
    }

    #[global_allocator]
    static ALLOCATOR: Arena = Arena;

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
        core::arch::wasm32::unreachable()
    }

    #[link(wasm_import_module = "vm_hooks")]
    extern "C" {
        fn read_args(dest: *mut u8);
        fn write_result(data: *const u8, len: usize);
        fn msg_value(dest: *mut u8);
        fn pay_for_memory_grow(pages: u16);
    }

    #[no_mangle]
    pub extern "C" fn user_entrypoint(len: usize) -> usize {
        // SAFETY: Stylus supplies the exact calldata length, host output
        // buffers are sized accordingly, and the host synchronously copies the
        // result. The stateless dispatcher makes no external EVM calls.
        unsafe {
            NEXT = 0;
            pay_for_memory_grow(0);
            let mut value = [0u8; 32];
            msg_value(value.as_mut_ptr());
            if value == [0; 32] && (4..=abi::MAX_CALLDATA).contains(&len) {
                let mut call = vec![0; len];
                read_args(call.as_mut_ptr());
                if let Ok(result) = abi::dispatch(&call) {
                    write_result(result.as_ptr(), result.len());
                    return 0;
                }
            }
            write_result(value.as_ptr(), 0);
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(s: &str) -> Vec<u8> {
        s.as_bytes()
            .chunks_exact(2)
            .map(|p| u8::from_str_radix(core::str::from_utf8(p).unwrap(), 16).unwrap())
            .collect()
    }

    fn order(is_buy: bool, amount: u128, limit_price: u128) -> IntentOrder {
        IntentOrder {
            is_buy,
            amount,
            limit_price,
        }
    }

    #[test]
    fn ethereum_keccak_standard_vectors() {
        assert_eq!(
            keccak256(b""),
            hex("c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470").as_slice()
        );
        assert_eq!(
            keccak256(b"abc"),
            hex("4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45").as_slice()
        );
    }

    #[test]
    fn keccak_rate_boundaries() {
        // Reference outputs from `cast keccak` on the indicated zero byte strings.
        for (len, expected) in [
            (
                135,
                "29e3704feeca7fb9ba229f0fa04d9b36449cf3ad6e1d85d9cfff3a10df9abc3e",
            ),
            (
                136,
                "3a5912a7c5faa06ee4fe906253e339467a9ce87d533c65be3c15cb231cdb25f9",
            ),
            (
                137,
                "bee7fbb405cb0d91a8775e338c4a5e4b5d6b2d051f687fa942043cffdc73bd28",
            ),
            (
                272,
                "a8005c7a3125b6c3629b4181eca54d18721e41fef639718d205beb00b366ed7d",
            ),
        ] {
            assert_eq!(keccak256(&vec![0; len]), hex(expected).as_slice());
        }
    }

    #[test]
    fn commitment_matches_solidity_abi_and_binds_all_fields() {
        // cast keccak $(cast abi-encode 'f(address,uint64,bool,uint128,uint128,bytes32)' ...)
        let (trader, id, buy, amount, price, salt) =
            ([0x11; 20], 42, true, WAD, 5 * WAD / 2, [0x22; 32]);
        let h = compute_commitment(trader, id, buy, amount, price, salt);
        assert_eq!(
            h,
            hex("4093164b17369d8df4f25db7f8c499fdc3335a0a27bba3edc6b336258ee02a4a").as_slice()
        );
        assert!(verify_commitment(h, trader, id, buy, amount, price, salt));
        for (t, i, b, a, p, s) in [
            ([0x12; 20], id, buy, amount, price, salt),
            (trader, id + 1, buy, amount, price, salt),
            (trader, id, !buy, amount, price, salt),
            (trader, id, buy, amount + 1, price, salt),
            (trader, id, buy, amount, price + 1, salt),
            (trader, id, buy, amount, price, [0x23; 32]),
        ] {
            assert!(!verify_commitment(h, t, i, b, a, p, s));
        }
    }

    #[test]
    fn mul_div_rounding_and_full_width_boundaries() {
        let m = u128::MAX;
        assert_eq!(wide_mul(m, m), (m - 1, 1));
        assert_eq!(mul_div_down(7, 3, 4), Ok(5));
        assert_eq!(mul_div_up(7, 3, 4), Ok(6));
        assert_eq!(mul_div_down(m, m, m), Ok(m));
        assert_eq!(mul_div_up(m, m, m), Ok(m));
        assert_eq!(mul_div_down(m - 1, m - 1, m), Ok(m - 2));
        assert_eq!(mul_div_up(m - 1, m - 1, m), Ok(m - 1));
        assert_eq!(mul_div_down(m - 1, m - 1, m - 2), Ok(m));
        assert_eq!(
            mul_div_up(m - 1, m - 1, m - 2),
            Err(ClearingError::Overflow)
        );
        assert_eq!(mul_div_down(m, m, m - 1), Err(ClearingError::Overflow));
        assert_eq!(mul_div_up(0, m, 0), Err(ClearingError::DivisionByZero));
    }

    #[test]
    fn exact_crossing_and_uniform_price_discovery() {
        let r = clear_batch(&[order(true, 9, 5 * WAD), order(false, 9, 5 * WAD)]).unwrap();
        assert_eq!(
            (
                r.clearing_price,
                r.matched_volume,
                r.total_cleared,
                r.total_refunded
            ),
            (5 * WAD, 9, 18, 0)
        );
        // At 4 the volume is 2, at 7 and 9 it is 7, and at 10 it is 3.
        let r = clear_batch(&[
            order(true, 4, 9),
            order(false, 5, 7),
            order(true, 3, 10),
            order(false, 2, 4),
        ])
        .unwrap();
        assert_eq!(
            (r.clearing_price, r.matched_volume, r.total_refunded),
            (7, 7, 0)
        );
    }

    #[test]
    fn partial_fills_use_largest_remainder_then_input_order() {
        let r = clear_batch(&[
            order(true, 3, 9),
            order(true, 3, 8),
            order(true, 2, 7),
            order(false, 4, 7),
            order(true, 10, 6),
            order(false, 1, 10),
        ])
        .unwrap();
        // Ideal allocations: 1.5, 1.5, 1; the first order gets the spare unit.
        assert_eq!(
            (
                r.clearing_price,
                r.matched_volume,
                r.total_cleared,
                r.total_refunded
            ),
            (7, 4, 8, 15)
        );
        assert_eq!(
            r.settlements.iter().map(|s| s.filled).collect::<Vec<_>>(),
            [2, 1, 1, 4, 0, 0]
        );
        let r = clear_batch(&[order(false, 2, 1), order(false, 3, 1), order(true, 2, 2)]).unwrap();
        assert_eq!(
            r.settlements.iter().map(|s| s.filled).collect::<Vec<_>>(),
            [1, 1, 2]
        );
    }

    #[test]
    fn empty_one_sided_and_uncrossed_batches_refund_everything() {
        for orders in [
            vec![],
            vec![order(true, 8, 9)],
            vec![order(false, 7, 9)],
            vec![order(true, 6, 3), order(false, 5, 4)],
            vec![order(true, 0, 9), order(false, 7, 9)],
        ] {
            let r = clear_batch(&orders).unwrap();
            assert_eq!(
                (r.clearing_price, r.matched_volume, r.total_cleared),
                (0, 0, 0)
            );
            assert_eq!(r.total_refunded, orders.iter().map(|o| o.amount).sum());
            assert_eq!(
                r.settlements,
                orders
                    .iter()
                    .map(|o| OrderSettlement {
                        filled: 0,
                        refunded: o.amount
                    })
                    .collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn zero_price_is_valid_but_zero_size_does_not_set_price() {
        let r = clear_batch(&[order(true, 4, 0), order(false, 4, 0)]).unwrap();
        assert_eq!((r.clearing_price, r.matched_volume), (0, 4));
        let r = clear_batch(&[order(true, 0, 4), order(true, 4, 9), order(false, 4, 7)]).unwrap();
        assert_eq!((r.clearing_price, r.matched_volume), (7, 4));
    }

    #[test]
    fn single_order_fixed_point_settlement_checks_eligibility_and_ratio() {
        let buy = order(true, u128::MAX, WAD);
        assert_eq!(
            compute_settlement(&buy, WAD, WAD),
            Ok(OrderSettlement {
                filled: u128::MAX,
                refunded: 0
            })
        );
        assert_eq!(
            compute_settlement(&buy, WAD + 1, WAD),
            Ok(OrderSettlement {
                filled: 0,
                refunded: u128::MAX
            })
        );
        let sell = order(false, 13, WAD);
        assert_eq!(
            compute_settlement(&sell, WAD, WAD / 2),
            Ok(OrderSettlement {
                filled: 6,
                refunded: 7
            })
        );
        assert_eq!(
            compute_settlement(&sell, WAD - 1, WAD),
            Ok(OrderSettlement {
                filled: 0,
                refunded: 13
            })
        );
        assert_eq!(
            compute_settlement(&sell, WAD, WAD + 1),
            Err(ClearingError::InvalidFillRatio)
        );
    }

    #[test]
    fn extreme_batch_uses_wide_pro_rata_and_checks_escrow_sum() {
        let m = u128::MAX;
        let n = m / 3;
        let r = clear_batch(&[order(true, n, m), order(true, n, m), order(false, n, m)]).unwrap();
        assert_eq!(
            (
                r.clearing_price,
                r.matched_volume,
                r.total_cleared,
                r.total_refunded
            ),
            (m, n, 2 * n, n)
        );
        assert_eq!(r.settlements[0].filled, n / 2 + 1);
        assert_eq!(r.settlements[1].filled, n / 2);
        assert_eq!(r.settlements[2].filled, n);
        assert_eq!(
            clear_batch(&[order(true, m, m), order(false, 1, m)]),
            Err(ClearingError::Overflow)
        );
    }

    #[test]
    fn max_price_sell_prorata_conserves_full_escrow() {
        let max = u128::MAX;
        let n = max / 3;
        let matched = n + 2;
        // Same remainder on the long sell side; first input wins even though
        // the second seller offered a lower limit. The pro-rata products exceed u128.
        let r = clear_batch(&[
            order(false, n - 1, max),
            order(false, n - 1, max - 1),
            order(true, matched, max),
        ])
        .unwrap();
        assert_eq!((r.clearing_price, r.matched_volume), (max, matched));
        assert_eq!(r.settlements[0].filled, matched / 2 + 1);
        assert_eq!(r.settlements[1].filled, matched / 2);
        assert_eq!(r.settlements[2].filled, matched);
        assert_eq!(r.total_cleared + r.total_refunded, max);
        assert_eq!(
            r.settlements.iter().map(|row| row.refunded).sum::<u128>(),
            max - 2 * matched
        );
    }

    #[test]
    fn tighter_ineligible_buy_near_escrow_limit_is_fully_refunded() {
        let max = u128::MAX;
        let r = clear_batch(&[
            order(true, max - 2, 0),
            order(true, 1, 3),
            order(false, 1, 2),
        ])
        .unwrap();
        assert_eq!((r.clearing_price, r.matched_volume), (2, 1));
        assert_eq!(
            r.settlements[0],
            OrderSettlement {
                filled: 0,
                refunded: max - 2
            }
        );
        assert_eq!((r.total_cleared, r.total_refunded), (2, max - 2));
    }

    #[test]
    fn noncrossing_limits_adjacent_at_max_price_do_not_trade() {
        let max = u128::MAX;
        let r = clear_batch(&[order(true, max - 1, max - 1), order(false, 1, max)]).unwrap();
        assert_eq!(
            (r.clearing_price, r.matched_volume, r.total_cleared),
            (0, 0, 0)
        );
        assert_eq!(r.total_refunded, max);
        assert_eq!(r.settlements[0].refunded, max - 1);
        assert_eq!(r.settlements[1].refunded, 1);
    }

    #[test]
    fn fifty_random_batches_match_brute_force_and_conserve() {
        let mut state = 0x1719_927a_3502_2820u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state as u128
        };
        for _ in 0..50 {
            let orders: Vec<_> = (0..next() % 48)
                .map(|_| order(next() & 1 == 0, next() % 101, next() % 20))
                .collect();
            let r = clear_batch(&orders).unwrap();
            let total = |price, side| {
                orders
                    .iter()
                    .filter(|o| {
                        o.is_buy == side
                            && (if side {
                                price <= o.limit_price
                            } else {
                                price >= o.limit_price
                            })
                    })
                    .map(|o| o.amount)
                    .sum::<u128>()
            };
            let (mut best_price, mut best_volume) = (0, 0);
            for p in 0..20 {
                let v = total(p, true).min(total(p, false));
                if v > best_volume {
                    (best_price, best_volume) = (p, v);
                }
            }
            assert_eq!(
                (r.clearing_price, r.matched_volume),
                (best_price, best_volume)
            );
            assert_eq!(r.settlements.len(), orders.len());
            let (mut buys, mut sells, mut refunds, mut escrow) = (0, 0, 0, 0);
            for (o, s) in orders.iter().zip(&r.settlements) {
                assert_eq!(s.filled + s.refunded, o.amount);
                if s.filled > 0 {
                    assert!(o.eligible(r.clearing_price));
                }
                if o.is_buy {
                    buys += s.filled;
                } else {
                    sells += s.filled;
                }
                if best_volume != 0 && o.eligible(best_price) {
                    let side = total(best_price, o.is_buy);
                    let ideal_numerator = o.amount * best_volume;
                    let floor = ideal_numerator / side;
                    let ceil = floor + u128::from(ideal_numerator % side != 0);
                    assert!((floor..=ceil).contains(&s.filled));
                }
                refunds += s.refunded;
                escrow += o.amount;
            }
            assert_eq!((buys, sells), (r.matched_volume, r.matched_volume));
            assert_eq!((buys + sells, refunds), (r.total_cleared, r.total_refunded));
            assert_eq!(r.total_cleared + r.total_refunded, escrow);
        }
    }

    #[test]
    fn abi_round_trip_and_cast_fixture() {
        let r = clear_batch(&[order(true, 5, 7), order(false, 2, 7)]).unwrap();
        let bytes = encode_stylus_clearing_result(&r);
        // cast abi-encode 'f(uint128,uint128,uint128,uint128,(uint128,uint128)[])' 7 2 4 3 '[(2,3),(2,0)]'
        assert_eq!(
            bytes,
            hex(concat!(
                "0000000000000000000000000000000000000000000000000000000000000007",
                "0000000000000000000000000000000000000000000000000000000000000002",
                "0000000000000000000000000000000000000000000000000000000000000004",
                "0000000000000000000000000000000000000000000000000000000000000003",
                "00000000000000000000000000000000000000000000000000000000000000a0",
                "0000000000000000000000000000000000000000000000000000000000000002",
                "0000000000000000000000000000000000000000000000000000000000000002",
                "0000000000000000000000000000000000000000000000000000000000000003",
                "0000000000000000000000000000000000000000000000000000000000000002",
                "0000000000000000000000000000000000000000000000000000000000000000",
            ))
        );
        assert_eq!(decode_stylus_clearing_result(&bytes), Ok(r));
        for orders in [vec![], vec![order(false, u128::MAX, u128::MAX)]] {
            let r = clear_batch(&orders).unwrap();
            assert_eq!(
                decode_stylus_clearing_result(&encode_stylus_clearing_result(&r)),
                Ok(r)
            );
        }
    }

    #[test]
    fn abi_decoder_rejects_noncanonical_or_truncated_data() {
        let good = encode_stylus_clearing_result(&clear_batch(&[order(false, 2, 7)]).unwrap());
        for len in 0..good.len() {
            assert_eq!(
                decode_stylus_clearing_result(&good[..len]),
                Err(ClearingError::InvalidAbi)
            );
        }
        for (i, v) in [(0, 1), (159, 128), (160, 255), (191, 0), (192, 1)] {
            let mut bad = good.clone();
            bad[i] = v;
            assert_eq!(
                decode_stylus_clearing_result(&bad),
                Err(ClearingError::InvalidAbi)
            );
        }
        let mut trailing = good;
        trailing.push(0);
        assert_eq!(
            decode_stylus_clearing_result(&trailing),
            Err(ClearingError::InvalidAbi)
        );
    }

    fn call(signature: &[u8], words: &[u128]) -> Vec<u8> {
        let mut data = keccak256(signature)[..4].to_vec();
        for &n in words {
            push_word(&mut data, n);
        }
        data
    }

    #[test]
    fn abi_clear_batch_enforces_order_capacity() {
        let encode = |count: u128| {
            let mut words = vec![32, count];
            for i in 0..count {
                words.extend([i % 2, 1, 7]);
            }
            call(b"clearBatch((bool,uint128,uint128)[])", &words)
        };
        let r = decode_stylus_clearing_result(&abi::dispatch(&encode(256)).unwrap()).unwrap();
        assert_eq!(
            (r.matched_volume, r.total_cleared, r.total_refunded),
            (128, 256, 0)
        );
        assert_eq!(r.settlements.len(), 256);
        assert!(r
            .settlements
            .iter()
            .all(|row| row.filled == 1 && row.refunded == 0));
        assert_eq!(abi::dispatch(&encode(257)), Err(ClearingError::InvalidAbi));
    }

    #[test]
    fn abi_entrypoints_accept_solidity_selectors_and_canonical_arguments() {
        let mut clear = call(
            b"clearBatch((bool,uint128,uint128)[])",
            &[32, 2, 1, 5, 7, 0, 2, 7],
        );
        let expected = clear_batch(&[order(true, 5, 7), order(false, 2, 7)]).unwrap();
        assert_eq!(
            abi::dispatch(&clear),
            Ok(encode_stylus_clearing_result(&expected))
        );
        clear[99] = 2; // noncanonical bool
        assert_eq!(abi::dispatch(&clear), Err(ClearingError::InvalidAbi));
        let settle = call(
            b"computeSettlement((bool,uint128,uint128),uint128,uint128)",
            &[1, 5, 7, 7, WAD / 2],
        );
        let bytes = abi::dispatch(&settle).unwrap();
        assert_eq!(
            (read_uint(&bytes[..32]), read_uint(&bytes[32..])),
            (Ok(2), Ok(3))
        );
        let compute = call(
            b"computeCommitment(address,uint64,bool,uint128,uint128,bytes32)",
            &[7, 42, 1, 5, 7, 19],
        );
        let hash = abi::dispatch(&compute).unwrap();
        let mut trader = [0; 20];
        trader[19] = 7;
        let mut salt = [0; 32];
        salt[31] = 19;
        assert_eq!(hash, compute_commitment(trader, 42, true, 5, 7, salt));
        let mut verify = call(
            b"verifyCommitment(bytes32,address,uint64,bool,uint128,uint128,bytes32)",
            &[],
        );
        verify.extend_from_slice(&hash);
        verify.extend_from_slice(&compute[4..]);
        assert_eq!(read_uint(&abi::dispatch(&verify).unwrap()), Ok(1));
        verify[4] ^= 1;
        assert_eq!(read_uint(&abi::dispatch(&verify).unwrap()), Ok(0));
    }
}
