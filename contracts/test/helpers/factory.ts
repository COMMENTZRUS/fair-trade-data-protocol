import { ethers } from "hardhat";

export async function deployDataUnionFactory(tokens: string[], initialOwner: string) {
  const FtdpAdminSplitter = await ethers.getContractFactory("FtdpAdminSplitter");
  const adminImpl = await FtdpAdminSplitter.deploy(true, "FTDPDataUnion");

  const FtdpERC20Splitter = await ethers.getContractFactory("FtdpERC20Splitter");
  const erc20Impl = await FtdpERC20Splitter.deploy(true, "FTDPDataUnion");

  const FtdpShareToken = await ethers.getContractFactory("FtdpShareToken");
  const shareImpl = await FtdpShareToken.deploy(true);

  const VotesSplitterShare = await ethers.getContractFactory("VotesSplitterShare");
  const votesImpl = await VotesSplitterShare.deploy(true);

  const Factory = await ethers.getContractFactory("DataUnionFactory");
  return Factory.deploy(
    tokens,
    initialOwner,
    await adminImpl.getAddress(),
    await erc20Impl.getAddress(),
    await shareImpl.getAddress(),
    await votesImpl.getAddress()
  );
}
