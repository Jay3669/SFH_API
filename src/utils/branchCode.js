const BRANCH_CODE_PREFIX = "BB";
const BRANCH_CODE_PATTERN = /^BB(\d+)$/i;

export function getNextBranchCode(codes) {
  const highestNumber = codes.reduce((highest, code) => {
    const match = BRANCH_CODE_PATTERN.exec(code);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);

  return `${BRANCH_CODE_PREFIX}${String(highestNumber + 1).padStart(2, "0")}`;
}
