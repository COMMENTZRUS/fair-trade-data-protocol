import { expect } from "chai";
import { ethers } from "hardhat";
import { keccak256, parseUnits, solidityPackedKeccak256, ZeroAddress } from "ethers";
import { deployDataUnionFactory } from "./helpers/factory";

describe("Enterprise Private Data Unions & Data Clean Rooms", function () {
  it("PrivateDataUnionRegistry enforces permissioned allowlists, single-use invites, pause & 2-step admin", async function () {
    const [owner, unionAdmin, memberA, buyerA, outsider, newAdmin] = await ethers.getSigners();
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    const usdc = await MockERC20.deploy("USD Coin", "USDC", 6);
    const tokens = [ZeroAddress, await usdc.getAddress()];

    const factory = await deployDataUnionFactory(tokens, owner.address);
    await factory.connect(unionAdmin).createAdminDataUnion("priv-1", "Private Enterprise Union", unionAdmin.address, tokens, ZeroAddress, 0);
    const splitterAddr = await factory.allUnions(0);

    const Registry = await ethers.getContractFactory("PrivateDataUnionRegistry");
    const registry = await Registry.deploy();

    const unionId = keccak256(ethers.toUtf8Bytes("private:us-media-1"));
    const policyHash = keccak256(ethers.toUtf8Bytes("policy:ccpa-soc2-v1"));
    await registry.connect(unionAdmin).registerPrivateUnion(unionId, splitterAddr, policyHash, true, true);

    expect(await registry.canContribute(unionId, unionAdmin.address)).to.equal(true);
    expect(await registry.canQuery(unionId, outsider.address)).to.equal(false);

    const inviteCode = "ftdp_inv_hh_2026";
    const inviteHash = solidityPackedKeccak256(["bytes32", "string"], [unionId, inviteCode]);
    const latestBlock = await ethers.provider.getBlock("latest");
    await registry.connect(unionAdmin).createInvite(unionId, inviteHash, 1, latestBlock!.timestamp + 3600);

    await registry.connect(memberA).acceptInvite(unionId, inviteCode);
    expect(await registry.canContribute(unionId, memberA.address)).to.equal(true);
    expect(await registry.canQuery(unionId, memberA.address)).to.equal(false);

    await expect(
      registry.connect(outsider).acceptInvite(unionId, inviteCode)
    ).to.be.revertedWithCustomError(registry, "InviteAlreadyUsed");

    await registry.connect(unionAdmin).setBuyersBatch(unionId, [buyerA.address], true);
    expect(await registry.canQuery(unionId, buyerA.address)).to.equal(true);

    await registry.connect(unionAdmin).setPaused(unionId, true);
    expect(await registry.canQuery(unionId, buyerA.address)).to.equal(false);

    await registry.connect(unionAdmin).transferUnionAdmin(unionId, newAdmin.address);
    await registry.connect(newAdmin).acceptUnionAdmin(unionId);
    await expect(
      registry.connect(unionAdmin).setPaused(unionId, false)
    ).to.be.revertedWithCustomError(registry, "NotUnionAdmin");
  });

  it("DataCleanRoomEscrow enforces analyst role, algorithm allowlist, k-anonymity floor & splits USDC 60/40", async function () {
    const [owner, roomAdmin, partnerA, partnerB, analyst, outsider, worker] = await ethers.getSigners();
    const MockERC20 = await ethers.getContractFactory("MockERC20");
    const usdc = await MockERC20.deploy("USD Coin", "USDC", 6);
    const usdcAddr = await usdc.getAddress();
    const tokens = [ZeroAddress, usdcAddr];
    await usdc.mint(analyst.address, parseUnits("20000", 6));

    const factory = await deployDataUnionFactory(tokens, owner.address);
    await factory.connect(roomAdmin).createAdminDataUnion("dcr-1", "Clean Room Pool", roomAdmin.address, tokens, ZeroAddress, 0);
    const splitterAddr = await factory.allUnions(0);
    const splitter = await ethers.getContractAt("FtdpAdminSplitter", splitterAddr);
    await splitter.connect(roomAdmin).setSharesMulti([
      { shareholder: partnerA.address, shares: 600 },
      { shareholder: partnerB.address, shares: 400 },
    ]);

    const Escrow = await ethers.getContractFactory("DataCleanRoomEscrow");
    const escrow = await Escrow.deploy(owner.address);
    await escrow.connect(owner).setAuthorizedWorker(worker.address, true);

    const roomId = keccak256(ethers.toUtf8Bytes("room:hh-retail-1"));
    const algoOk = keccak256(ethers.toUtf8Bytes("algo:audience_overlap:v1"));
    const algoBad = keccak256(ethers.toUtf8Bytes("algo:raw_export:v1"));
    const policyHash = keccak256(ethers.toUtf8Bytes("policy:k50"));

    await expect(
      escrow.connect(roomAdmin).createCleanRoom(roomId, splitterAddr, usdcAddr, 5, 50000, policyHash)
    ).to.be.revertedWithCustomError(escrow, "CohortBelowMinimum");

    await escrow.connect(roomAdmin).createCleanRoom(roomId, splitterAddr, usdcAddr, 50, 50000, policyHash);
    await escrow.connect(roomAdmin).setParticipant(roomId, analyst.address, 2);
    await escrow.connect(roomAdmin).setApprovedAlgorithm(roomId, algoOk, true);

    const fee = parseUnits("2500", 6);
    const latestBlock = await ethers.provider.getBlock("latest");
    const deadline = latestBlock!.timestamp + 3600;
    const paramsHash = keccak256(ethers.toUtf8Bytes("params:hh"));
    await usdc.connect(analyst).approve(await escrow.getAddress(), fee);

    await expect(
      escrow.connect(outsider).submitRoomJob(roomId, algoOk, paramsHash, fee, deadline)
    ).to.be.revertedWithCustomError(escrow, "Unauthorized");

    await expect(
      escrow.connect(analyst).submitRoomJob(roomId, algoBad, paramsHash, fee, deadline)
    ).to.be.revertedWithCustomError(escrow, "AlgorithmNotApproved");

    await escrow.connect(analyst).submitRoomJob(roomId, algoOk, paramsHash, fee, deadline);

    const resultHash = keccak256(ethers.toUtf8Bytes("cid:overlap"));
    const attHash = keccak256(ethers.toUtf8Bytes("attest:tee"));
    await expect(
      escrow.connect(worker).completeRoomJob(1, resultHash, attHash, 25)
    ).to.be.revertedWithCustomError(escrow, "CohortTooSmall");

    await escrow.connect(worker).completeRoomJob(1, resultHash, attHash, 142);
    await splitter.withdrawAll(partnerA.address, usdcAddr);
    await splitter.withdrawAll(partnerB.address, usdcAddr);
    expect(await usdc.balanceOf(partnerA.address)).to.equal(parseUnits("1500", 6));
    expect(await usdc.balanceOf(partnerB.address)).to.equal(parseUnits("1000", 6));
  });
});
