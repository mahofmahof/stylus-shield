// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface Vm {
    function deal(address account, uint256 newBalance) external;
    function prank(address sender) external;
    function warp(uint256 timestamp) external;
    function expectRevert(bytes4 selector) external;
}

abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function assertEq(uint256 actual, uint256 expected) internal pure {
        require(actual == expected, "uint equality");
    }

    function assertEq(address actual, address expected) internal pure {
        require(actual == expected, "address equality");
    }

    function assertTrue(bool value) internal pure {
        require(value, "expected true");
    }

    function assertFalse(bool value) internal pure {
        require(!value, "expected false");
    }

    function assertLe(uint256 a, uint256 b) internal pure {
        require(a <= b, "expected a <= b");
    }

    function assertGe(uint256 a, uint256 b) internal pure {
        require(a >= b, "expected a >= b");
    }

    function assertGt(uint256 a, uint256 b) internal pure {
        require(a > b, "expected a > b");
    }
}
