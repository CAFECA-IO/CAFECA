// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

// Info: (20261224 - Luphia) 保留次數與實付額分別按當下時間計算。跨日未結款不會離開 held。
library SpendWindow {
    uint16 internal constant MAX_USES = 32;
    uint16 internal constant MAX_OPEN = 8;

    struct Payment {
        uint48 at;
        uint128 amount;
    }

    struct Window {
        uint48[] reservations;
        Payment[] payments;
        uint128 held;
        uint16 open;
    }

    error Capacity();

    function usage(Window storage w) internal view returns (uint256 recent, uint256 count) {
        for (uint256 i; i < w.payments.length; ++i) {
            Payment storage p = w.payments[i];
            if (p.at + 1 days > block.timestamp) recent += p.amount;
        }
        for (uint256 i; i < w.reservations.length; ++i) {
            if (w.reservations[i] + 1 days > block.timestamp) ++count;
        }
    }

    function reserve(Window storage w, uint128 cost, uint128 cap, uint16 uses) internal {
        (uint256 recent, uint256 count) = usage(w);
        if (w.open >= MAX_OPEN || count >= uses || recent + w.held + cost > cap) revert Capacity();
        uint256 n = w.reservations.length;
        for (uint256 i = n; i > 0; --i) {
            if (w.reservations[i - 1] + 1 days <= block.timestamp) {
                w.reservations[i - 1] = w.reservations[--n];
                w.reservations.pop();
            }
        }
        w.reservations.push(uint48(block.timestamp));
        w.held += cost;
        w.open += 1;
    }

    function close(Window storage w, uint128 reserved, uint128 paid) internal {
        w.held -= reserved;
        w.open -= 1;
        if (paid == 0) return;
        uint256 n = w.payments.length;
        for (uint256 i = n; i > 0; --i) {
            if (w.payments[i - 1].at + 1 days <= block.timestamp) {
                w.payments[i - 1] = w.payments[--n];
                w.payments.pop();
            }
        }
        // Info: (20261224 - Luphia) 一天內付款筆數最多是當期保留筆數加上期初未結筆數。
        if (n >= MAX_OPEN + MAX_USES) revert Capacity();
        w.payments.push(Payment(uint48(block.timestamp), paid));
    }
}
