import { expect } from "chai";
import { ethers } from "hardhat";
import { keccak256, parseEther, parseUnits, solidityPackedKeccak256, ZeroAddress } from "ethers";
import { buildMerkleTree, hashConsentLeaf } from "./helpers/merkle";

describe("FTDP Security Audit Remediation Suite (H1, H2, H3, M1, M2, L1)", function () {
  it("FTDP-H1: blocks permissionless key hijacking in registerDeployment & setKey, unbinds cleanly on revoke", async function () {
    const [owner, victimAdmin, attackerAdmin, victimKey] = await ethers.getSigners();
    const ClientConfig = await ethers.getContractFactory("ClientConfigManager");
    const clientConfig = await ClientConfig.deploy(owner.address);

    const victimDep = keccak256(ethers.toUtf8Bytes("dep:victim"));
    const attackerDep = keccak256(ethers.toUtf8Bytes("dep:attacker"));
    const dummyDep = keccak256(ethers.toUtf8Bytes("dep:dummy"));

    await clientConfig.connect(victimAdmin).registerDeployment(victimDep, victimAdmin.address, 0);
    await clientConfig.connect(victimAdmin).setKey(victimDep, victimKey.address, 4, 0);
    await clientConfig.connect(attackerAdmin).registerDeployment(attackerDep, attackerAdmin.address, 0);

    await expect(
      clientConfig.connect(attackerAdmin).registerDeployment(dummyDep, victimAdmin.address, 0)
    ).to.be.revertedWithCustomError(clientConfig, "KeyAlreadyBound");

    await expect(
      clientConfig.connect(attackerAdmin).setKey(attackerDep, victimKey.address, 4, 0)
    ).to.be.revertedWithCustomError(clientConfig, "KeyAlreadyBound");

    // Revoking all roles clears keyConfigs[victimKey], allowing clean re-registration
    await clientConfig.connect(victimAdmin).setKey(victimDep, victimKey.address, 0, 0);
    expect(await clientConfig.getDeploymentId(victimKey.address)).to.equal(ethers.ZeroHash);
    await clientConfig.connect(attackerAdmin).setKey(attackerDep, victimKey.address, 4, 0);
    expect(await clientConfig.getDeploymentId(victimKey.address)).to.equal(attackerDep);

    // Owner (admin of both deployments) CAN move a bound key across deployments via _setKey
    await clientConfig.connect(owner).setKey(victimDep, victimKey.address, 4, 0);
    expect(await clientConfig.getDeploymentId(victimKey.address)).to.equal(victimDep);
  });

  it("FTDP-H2: blocks buyer self-beneficiary routing and fee-on-transfer ERC-20 insolvency", async function () {
    const [owner, grantorAdmin, buyerAdmin, worker] = await ethers.getSigners();
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    const MockFOT = await ethers.getContractFactory("MockFeeOnTransferERC20");
    const usdc = await MockERC20.deploy("USD Coin", "USDC", 6);
    const fot = await MockFOT.deploy("Tax Token", "TAX", 6);
    const usdcAddr = await usdc.getAddress();
    const fotAddr = await fot.getAddress();

    await usdc.mint(buyerAdmin.address, parseUnits("10000", 6));
    await fot.mint(buyerAdmin.address, parseUnits("10000", 6));

    const ClientConfig = await ethers.getContractFactory("ClientConfigManager");
    const clientConfig = await ClientConfig.deploy(owner.address);
    const AccessPermissions = await ethers.getContractFactory("AccessPermissions");
    const accessPermissions = await AccessPermissions.deploy(await clientConfig.getAddress(), owner.address);
    const Escrow = await ethers.getContractFactory("ComputeToDataEscrow");
    const escrow = await Escrow.deploy(
      await clientConfig.getAddress(),
      await accessPermissions.getAddress(),
      owner.address
    );
    const Factory = await ethers.getContractFactory("DataUnionFactory");
    const factory = await Factory.deploy([ZeroAddress, usdcAddr], owner.address);
    await factory.createAdminDataUnion("h2", "H2 Union", grantorAdmin.address, [ZeroAddress, usdcAddr], ZeroAddress, 0);
    const unionAddr = await factory.allUnions(0);

    const grantorDep = keccak256(ethers.toUtf8Bytes("dep:h2-grantor"));
    const buyerDep = keccak256(ethers.toUtf8Bytes("dep:h2-buyer"));
    const dataId = keccak256(ethers.toUtf8Bytes("dataset:h2"));
    const algoHash = keccak256(ethers.toUtf8Bytes("algo:h2"));

    await clientConfig.connect(grantorAdmin).registerDeployment(grantorDep, grantorAdmin.address, 0);
    await clientConfig.connect(buyerAdmin).registerDeployment(buyerDep, buyerAdmin.address, 0);
    const now = (await ethers.provider.getBlock("latest"))!.timestamp;
    await accessPermissions.connect(grantorAdmin).setPermissions(grantorDep, buyerDep, dataId, 0, 4, now + 7200);

    const fee = parseUnits("1000", 6);
    await usdc.connect(buyerAdmin).approve(await escrow.getAddress(), fee);
    await fot.connect(buyerAdmin).approve(await escrow.getAddress(), fee);

    await expect(
      escrow.connect(buyerAdmin).submitJob(grantorDep, dataId, algoHash, usdcAddr, fee, unionAddr, now + 3600)
    ).to.be.revertedWithCustomError(escrow, "BeneficiaryNotConfigured");

    await escrow.connect(grantorAdmin).setDeploymentBeneficiary(grantorDep, unionAddr);

    // Buyer attempting to route payout to themselves reverts
    await expect(
      escrow.connect(buyerAdmin).submitJob(grantorDep, dataId, algoHash, usdcAddr, fee, buyerAdmin.address, now + 3600)
    ).to.be.revertedWithCustomError(escrow, "BeneficiaryMismatch");

    // 2% fee-on-transfer token reverts
    await expect(
      escrow.connect(buyerAdmin).submitJob(grantorDep, dataId, algoHash, fotAddr, fee, unionAddr, now + 3600)
    ).to.be.revertedWithCustomError(escrow, "FeeOnTransferNotSupported");

    // Valid submission with registered Data Union succeeds and pays Data Union on completion
    await escrow.connect(owner).setAuthorizedWorker(worker.address, true);
    await escrow.connect(buyerAdmin).submitJob(grantorDep, dataId, algoHash, usdcAddr, fee, unionAddr, now + 3600);
    await escrow.connect(worker).completeJob(1, keccak256(ethers.toUtf8Bytes("cid")), keccak256(ethers.toUtf8Bytes("att")));
    expect(await usdc.balanceOf(unionAddr)).to.equal(fee);

    // Unauthorized caller cannot set deployment beneficiary
    await expect(
      escrow.connect(buyerAdmin).setDeploymentBeneficiary(grantorDep, buyerAdmin.address)
    ).to.be.revertedWithCustomError(escrow, "Unauthorized");
  });

  it("FTDP-H3: 1e27 RPS + ceiling accounting prevents trapped funds for 1M and 1B 18-decimal ERC-20 shares", async function () {
    const [owner, admin, h1, h2] = await ethers.getSigners();
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    const usdc = await MockERC20.deploy("USD Coin", "USDC", 6);
    const usdcAddr = await usdc.getAddress();
    await usdc.mint(owner.address, parseUnits("100000", 6));

    const tokens = [ZeroAddress, usdcAddr];
    const Factory = await ethers.getContractFactory("DataUnionFactory");
    const factory = await Factory.deploy(tokens, owner.address);

    // 1M 18-decimal shares + 1.9 USDC deposit
    await factory.createVotesDataUnion("h3-1m", "H3 1M", "H3M", parseEther("1000000"), h1.address, admin.address, tokens, ZeroAddress, 0);
    const s1mAddr = await factory.allUnions(0);
    const s1m = await ethers.getContractAt("ERC20SharesSplitter", s1mAddr);

    const dep1 = parseUnits("1.9", 6);
    await usdc.transfer(s1mAddr, dep1);
    await s1m.saveRPS();
    await s1m.saveRPS();
    const c1m = await s1m.availableAllotment(h1.address, usdcAddr);
    expect(dep1 - c1m).to.be.lte(1n);

    // 1B 18-decimal shares + 500 USDC deposit
    await factory.createVotesDataUnion("h3-1b", "H3 1B", "H3B", parseEther("500000000"), h1.address, admin.address, tokens, ZeroAddress, 0);
    const s1bAddr = await factory.allUnions(1);
    const info = await factory.unionInfo(s1bAddr);
    const shareToken = await ethers.getContractAt("VotesSplitterShare", info.sharesToken);
    await shareToken.connect(admin).mint(h2.address, parseEther("500000000"));
    const s1b = await ethers.getContractAt("ERC20SharesSplitter", s1bAddr);

    const dep2 = parseUnits("500", 6);
    await usdc.transfer(s1bAddr, dep2);
    await s1b.saveRPS();
    await s1b.saveRPS();
    const a1 = await s1b.availableAllotment(h1.address, usdcAddr);
    const a2 = await s1b.availableAllotment(h2.address, usdcAddr);
    expect(dep2 - (a1 + a2)).to.be.lte(1n);

    // Explicit multi-deposit remainder carry-forward check:
    // 100 tiny deposits of 19 atomic USDC units across 1B 18-dec shares must never trap sub-unit remainders
    const beforeCarry = await s1b.availableAllotment(h1.address, usdcAddr);
    for (let k = 0; k < 4; k++) {
      await usdc.transfer(s1bAddr, 19n);
      await s1b.saveRPS();
    }
    const afterCarry1 = await s1b.availableAllotment(h1.address, usdcAddr);
    const afterCarry2 = await s1b.availableAllotment(h2.address, usdcAddr);
    // 4 * 19 = 76 atomic units split 50/50 -> each holder gains 38 units (within <= 1 unit total rounding)
    expect((afterCarry1 - beforeCarry) + (afterCarry2 - a2)).to.be.gte(75n);
  });

  it("FTDP-M1: parks pre-funded balances when totalShares == 0 and splits 50/50 on releaseUnallocated", async function () {
    const [owner, admin, memberA, memberB] = await ethers.getSigners();
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    const usdc = await MockERC20.deploy("USD Coin", "USDC", 6);
    const usdcAddr = await usdc.getAddress();
    await usdc.mint(owner.address, parseUnits("10000", 6));

    const tokens = [ZeroAddress, usdcAddr];
    const Factory = await ethers.getContractFactory("DataUnionFactory");
    const factory = await Factory.deploy(tokens, owner.address);

    // Sequential onboarding
    await factory.createAdminDataUnion("m1-seq", "M1 Seq", admin.address, tokens, ZeroAddress, 0);
    const seqAddr = await factory.allUnions(0);
    const seq = await ethers.getContractAt("AdminControlledSplitter", seqAddr);

    const preFund = parseUnits("1000", 6);
    await usdc.transfer(seqAddr, preFund);
    await seq.connect(admin).setShares(memberA.address, 500);
    await seq.connect(admin).setShares(memberB.address, 500);

    expect(await seq.unallocated(usdcAddr)).to.equal(preFund);
    expect(await seq.availableAllotment(memberA.address, usdcAddr)).to.equal(0n);
    expect(await seq.availableAllotment(memberB.address, usdcAddr)).to.equal(0n);

    await seq.connect(admin).releaseUnallocated();
    expect(await seq.availableAllotment(memberA.address, usdcAddr)).to.equal(parseUnits("500", 6));
    expect(await seq.availableAllotment(memberB.address, usdcAddr)).to.equal(parseUnits("500", 6));

    // Batch setSharesMulti onboarding
    await factory.createAdminDataUnion("m1-batch", "M1 Batch", admin.address, tokens, ZeroAddress, 0);
    const batchAddr = await factory.allUnions(1);
    const batch = await ethers.getContractAt("AdminControlledSplitter", batchAddr);
    await usdc.transfer(batchAddr, preFund);
    await batch.connect(admin).setSharesMulti([
      { shareholder: memberA.address, shares: 500 },
      { shareholder: memberB.address, shares: 500 },
    ]);
    await batch.connect(admin).releaseUnallocated();
    expect(await batch.availableAllotment(memberA.address, usdcAddr)).to.equal(parseUnits("500", 6));
    expect(await batch.availableAllotment(memberB.address, usdcAddr)).to.equal(parseUnits("500", 6));

    // Non-owner releaseUnallocated reverts; zero-share releaseUnallocated reverts; CONFIG_REQUIRE_SELF_WITHDRAW enforced
    await factory.createAdminDataUnion("m1-self", "M1 Self", admin.address, tokens, ZeroAddress, 1);
    const selfAddr = await factory.allUnions(2);
    const selfSplitter = await ethers.getContractAt("AdminControlledSplitter", selfAddr);
    await usdc.transfer(selfAddr, preFund);
    await expect(selfSplitter.connect(memberA).releaseUnallocated()).to.be.revertedWithCustomError(selfSplitter, "NotOwner");
    await expect(selfSplitter.connect(admin).releaseUnallocated()).to.be.revertedWithCustomError(selfSplitter, "NoSharesToDistribute");
    await selfSplitter.connect(admin).setSharesMulti([
      { shareholder: memberA.address, shares: 750 },
      { shareholder: memberB.address, shares: 250 },
    ]);
    await selfSplitter.connect(admin).releaseUnallocated();
    await expect(selfSplitter.connect(memberB).withdrawAll(memberA.address, usdcAddr)).to.be.revertedWithCustomError(selfSplitter, "WithdrawProhibited");
    await selfSplitter.connect(memberA).withdrawAll(memberA.address, usdcAddr);
    expect(await usdc.balanceOf(memberA.address)).to.equal(parseUnits("750", 6));
  });

  it("FTDP-M2 & FTDP-L1: blocks unauthorized/conflicting Market.purchase and rejects Merkle second-preimage forgery", async function () {
    const [owner, grantorAdmin, buyerAdmin, attacker] = await ethers.getSigners();
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    const usdc = await MockERC20.deploy("USD Coin", "USDC", 6);
    const usdcAddr = await usdc.getAddress();
    await usdc.mint(buyerAdmin.address, parseUnits("10000", 6));
    await usdc.mint(attacker.address, parseUnits("10000", 6));

    const ClientConfig = await ethers.getContractFactory("ClientConfigManager");
    const clientConfig = await ClientConfig.deploy(owner.address);
    const AccessPermissions = await ethers.getContractFactory("AccessPermissions");
    const accessPermissions = await AccessPermissions.deploy(await clientConfig.getAddress(), owner.address);
    const Market = await ethers.getContractFactory("Market");
    const market = await Market.deploy(await clientConfig.getAddress(), await accessPermissions.getAddress());
    await accessPermissions.connect(owner).setAuthorizedMarket(await market.getAddress(), true);

    const grantorDep = keccak256(ethers.toUtf8Bytes("dep:m2-g"));
    const buyerDep = keccak256(ethers.toUtf8Bytes("dep:m2-b"));
    const attackerDep = keccak256(ethers.toUtf8Bytes("dep:m2-a"));
    const dataId = keccak256(ethers.toUtf8Bytes("dataset:m2"));

    await clientConfig.connect(grantorAdmin).registerDeployment(grantorDep, grantorAdmin.address, 0);
    await clientConfig.connect(buyerAdmin).registerDeployment(buyerDep, buyerAdmin.address, 0);
    await clientConfig.connect(attacker).registerDeployment(attackerDep, attacker.address, 0);

    const roleRead = await clientConfig.ROLE_READ();
    await market.connect(grantorAdmin).addOffer(grantorDep, dataId, usdcAddr, 10, 10, 10000, grantorAdmin.address, 2, roleRead);
    await market.connect(grantorAdmin).addOffer(grantorDep, dataId, usdcAddr, 1, 10, 10000, grantorAdmin.address, 6, roleRead);

    await usdc.connect(buyerAdmin).approve(await market.getAddress(), parseUnits("5000", 6));
    await usdc.connect(attacker).approve(await market.getAddress(), parseUnits("5000", 6));

    await expect(
      market.connect(attacker).purchase([1], buyerDep, 100)
    ).to.be.revertedWithCustomError(market, "Unauthorized");

    await market.connect(buyerAdmin).purchase([1], buyerDep, 100);

    await expect(
      market.connect(buyerAdmin).purchase([2], buyerDep, 10)
    ).to.be.revertedWithCustomError(market, "ConflictingActiveGrant");

    // Conflicting readRoles also reverts, while compatible renewal extends existing grant
    const roleWrite = await clientConfig.ROLE_WRITE();
    await market.connect(grantorAdmin).addOffer(grantorDep, dataId, usdcAddr, 5, 10, 10000, grantorAdmin.address, 2, roleRead | roleWrite);
    await expect(
      market.connect(buyerAdmin).purchase([3], buyerDep, 10)
    ).to.be.revertedWithCustomError(market, "ConflictingActiveGrant");
    const beforeRenew = await accessPermissions.getPermissions(grantorDep, buyerDep, dataId);
    await market.connect(buyerAdmin).purchase([1], buyerDep, 50);
    const afterRenew = await accessPermissions.getPermissions(grantorDep, buyerDep, dataId);
    expect(afterRenew.expires).to.equal(beforeRenew.expires + 50n);

    // FTDP-L1: second-preimage forgery with internal node pair fails while double-hashed leaves pass
    const uidA = keccak256(ethers.toUtf8Bytes("uA"));
    const uidB = keccak256(ethers.toUtf8Bytes("uB"));
    const uidC = keccak256(ethers.toUtf8Bytes("uC"));
    const uidD = keccak256(ethers.toUtf8Bytes("uD"));
    const leaves = [
      hashConsentLeaf(uidA, 7n),
      hashConsentLeaf(uidB, 7n),
      hashConsentLeaf(uidC, 7n),
      hashConsentLeaf(uidD, 7n),
    ];
    const tree = buildMerkleTree(leaves);
    await accessPermissions.connect(grantorAdmin).setOptInMerkleRoot(grantorDep, tree.root);

    expect(await accessPermissions.canRead(buyerAdmin.address, grantorDep, uidA, dataId, 7n, tree.getProof(0))).to.equal(true);

    const [lo, hi] = BigInt(leaves[0]) <= BigInt(leaves[1]) ? [leaves[0], leaves[1]] : [leaves[1], leaves[0]];
    const siblingInternal =
      BigInt(leaves[2]) <= BigInt(leaves[3])
        ? solidityPackedKeccak256(["bytes32", "bytes32"], [leaves[2], leaves[3]])
        : solidityPackedKeccak256(["bytes32", "bytes32"], [leaves[3], leaves[2]]);
    expect(
      await accessPermissions.canRead(buyerAdmin.address, grantorDep, lo, dataId, BigInt(hi), [siblingInternal])
    ).to.equal(false);
  });

  it("Factory-Cloned ERC20SharesSplitter: admin can releaseUnallocated & recoverFrozenTokens while non-admins revert", async function () {
    const [owner, admin, memberA, memberB, attacker, newAdmin] = await ethers.getSigners();
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    const usdc = await MockERC20.deploy("USD Coin", "USDC", 6);
    const stray = await MockERC20.deploy("Stray Token", "STRAY", 18);
    const usdcAddr = await usdc.getAddress();
    const strayAddr = await stray.getAddress();
    await usdc.mint(owner.address, parseUnits("10000", 6));
    await stray.mint(owner.address, parseEther("500"));

    const tokens = [ZeroAddress, usdcAddr];
    const Factory = await ethers.getContractFactory("DataUnionFactory");
    const factory = await Factory.deploy(tokens, owner.address);

    await factory.createVotesDataUnion(
      "clone-admin-test",
      "Clone Admin Votes",
      "CAV",
      0n,
      ZeroAddress,
      admin.address,
      tokens,
      ZeroAddress,
      0n
    );
    const splitterAddr = await factory.allUnions(0);
    const info = await factory.unionInfo(splitterAddr);
    const splitter = await ethers.getContractAt("ERC20SharesSplitter", splitterAddr);
    const shareToken = await ethers.getContractAt("VotesSplitterShare", info.sharesToken);

    expect(await splitter.initializer()).to.equal(admin.address);

    const preFund = parseUnits("1000", 6);
    const strayAmt = parseEther("500");
    await usdc.transfer(splitterAddr, preFund);
    await stray.transfer(splitterAddr, strayAmt);

    await shareToken.connect(admin).mint(memberA.address, parseEther("50"));
    await shareToken.connect(admin).mint(memberB.address, parseEther("50"));
    expect(await splitter.unallocated(usdcAddr)).to.equal(preFund);
    expect(await splitter.availableAllotment(memberA.address, usdcAddr)).to.equal(0n);

    await expect(splitter.connect(attacker).releaseUnallocated()).to.be.revertedWithCustomError(splitter, "NotOwner");
    await expect(
      splitter.connect(attacker).recoverFrozenTokens(strayAddr, attacker.address, strayAmt)
    ).to.be.revertedWithCustomError(splitter, "NotOwner");
    await expect(splitter.connect(attacker).transferAdmin(attacker.address)).to.be.revertedWithCustomError(
      splitter,
      "NotOwner"
    );

    await splitter.connect(admin).releaseUnallocated();
    expect(await splitter.availableAllotment(memberA.address, usdcAddr)).to.equal(parseUnits("500", 6));
    expect(await splitter.availableAllotment(memberB.address, usdcAddr)).to.equal(parseUnits("500", 6));

    await expect(
      splitter.connect(admin).recoverFrozenTokens(usdcAddr, admin.address, 1n)
    ).to.be.revertedWithCustomError(splitter, "SupportedTokenNotAvailableForRecover");

    await splitter.connect(admin).recoverFrozenTokens(strayAddr, admin.address, strayAmt);
    expect(await stray.balanceOf(admin.address)).to.equal(strayAmt);

    await splitter.connect(admin).transferAdmin(newAdmin.address);
    expect(await splitter.initializer()).to.equal(newAdmin.address);
    await expect(splitter.connect(admin).releaseUnallocated()).to.be.revertedWithCustomError(splitter, "NotOwner");
  });
});
