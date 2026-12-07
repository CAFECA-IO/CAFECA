// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title CafecaAnchor
/// @notice CAFECA 通用存證合約（計畫 A-1、E-2、M-3）：資產 epoch、資料證明批次、稽核紀錄都以
///         「序列種類 seqType ＋ 遞增序號 seqId」上鏈。每筆 header 以 prevHeaderHash 串接成鏈，
///         headerHash 不含 chainId，所以同一份歷史可以原樣重新上傳到另一條鏈（換鏈時 headerHash 相同）。
/// @dev    只記錄雜湊，不記錄任何個資或身分資料（區塊鏈只承載證明，不承載身分）。
contract CafecaAnchor {
    bytes32 public constant HEADER_TAG = keccak256("CAFECA_ANCHOR_HEADER_V1");

    struct Head {
        uint64 seqId;
        bytes32 headerHash;
    }

    address public owner;
    address public pendingOwner;
    mapping(address => bool) public isOperator;
    mapping(bytes32 seqType => Head) public heads;
    /// @notice 從中途開始的序列（換鏈時以 checkpoint 接續）：checkpoint 之前的歷史只能 backfill
    mapping(bytes32 seqType => uint64) public checkpointOf;

    event Anchored(
        bytes32 indexed seqType,
        uint64 indexed seqId,
        bytes32 root,
        bytes32 headerHash,
        bytes32 prevHeaderHash,
        bytes32 metaHash,
        address by
    );
    event Checkpointed(bytes32 indexed seqType, uint64 indexed seqId, bytes32 headerHash, bytes32 historyRoot, bytes32 metaHash, address by);
    event Backfilled(bytes32 indexed seqType, uint64 indexed seqId, bytes32 root, bytes32 headerHash, bytes32 prevHeaderHash, address by);
    event OperatorSet(address indexed operator, bool allowed);
    event OwnershipTransferStarted(address indexed next);
    event OwnershipTransferred(address indexed owner);

    error OnlyOwner();
    error OnlyOperator();
    error SeqIdMismatch(uint64 expected);
    error PrevHeaderMismatch(bytes32 expected);
    error AlreadyStarted();
    error NotBeforeCheckpoint(uint64 checkpoint);
    error ZeroRoot();

    constructor(address owner_, address operator_) {
        owner = owner_;
        emit OwnershipTransferred(owner_);
        if (operator_ != address(0)) {
            isOperator[operator_] = true;
            emit OperatorSet(operator_, true);
        }
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier onlyOperator() {
        if (!isOperator[msg.sender]) revert OnlyOperator();
        _;
    }

    function setOperator(address operator, bool allowed) external onlyOwner {
        isOperator[operator] = allowed;
        emit OperatorSet(operator, allowed);
    }

    function transferOwnership(address next) external onlyOwner {
        pendingOwner = next;
        emit OwnershipTransferStarted(next);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert OnlyOwner();
        owner = pendingOwner;
        pendingOwner = address(0);
        emit OwnershipTransferred(owner);
    }

    /// @notice 計算 header 雜湊（與鏈無關，換鏈後相同）
    function headerHashOf(bytes32 seqType, uint64 seqId, bytes32 root, bytes32 prevHeaderHash, bytes32 metaHash)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(HEADER_TAG, seqType, seqId, root, prevHeaderHash, metaHash));
    }

    /// @notice 依序上鏈一筆：seqId 必須是上一筆 +1，prevHeaderHash 必須等於上一筆的 headerHash
    function anchor(bytes32 seqType, uint64 seqId, bytes32 root, bytes32 prevHeaderHash, bytes calldata meta)
        external
        onlyOperator
        returns (bytes32 headerHash)
    {
        if (root == bytes32(0)) revert ZeroRoot();
        Head memory h = heads[seqType];
        if (seqId != h.seqId + 1) revert SeqIdMismatch(h.seqId + 1);
        if (prevHeaderHash != h.headerHash) revert PrevHeaderMismatch(h.headerHash);
        bytes32 metaHash = keccak256(meta);
        headerHash = headerHashOf(seqType, seqId, root, prevHeaderHash, metaHash);
        heads[seqType] = Head(seqId, headerHash);
        emit Anchored(seqType, seqId, root, headerHash, prevHeaderHash, metaHash, msg.sender);
    }

    /// @notice 換鏈：在新鏈上從既有歷史的最後一筆接續（只能在序列尚未開始時使用）。
    /// @param headerHash  舊歷史最後一筆（第 seqId 筆）的 headerHash
    /// @param historyRoot 舊歷史全部 header 的 Merkle root（之後可逐筆 backfill）
    function checkpoint(bytes32 seqType, uint64 seqId, bytes32 headerHash, bytes32 historyRoot, bytes calldata meta)
        external
        onlyOperator
    {
        if (heads[seqType].seqId != 0) revert AlreadyStarted();
        if (headerHash == bytes32(0) || historyRoot == bytes32(0)) revert ZeroRoot();
        heads[seqType] = Head(seqId, headerHash);
        checkpointOf[seqType] = seqId;
        emit Checkpointed(seqType, seqId, headerHash, historyRoot, keccak256(meta), msg.sender);
    }

    /// @notice 換鏈後在背景補上 checkpoint 之前的單筆歷史（不改變目前的 head）
    function backfill(bytes32 seqType, uint64 seqId, bytes32 root, bytes32 prevHeaderHash, bytes calldata meta)
        external
        onlyOperator
        returns (bytes32 headerHash)
    {
        uint64 cp = checkpointOf[seqType];
        if (seqId == 0 || seqId > cp) revert NotBeforeCheckpoint(cp);
        if (root == bytes32(0)) revert ZeroRoot();
        headerHash = headerHashOf(seqType, seqId, root, prevHeaderHash, keccak256(meta));
        emit Backfilled(seqType, seqId, root, headerHash, prevHeaderHash, msg.sender);
    }
}
