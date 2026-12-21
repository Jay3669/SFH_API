export function getNextEmployeeId(branchCode, employeeIds) {
  const prefix = `${String(branchCode).trim().toUpperCase()}-EMP`;
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^${escapedPrefix}(\\d+)$`, "i");
  const highestNumber = employeeIds.reduce((highest, employeeId) => {
    const match = pattern.exec(String(employeeId ?? ""));
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);

  return `${prefix}${String(highestNumber + 1).padStart(4, "0")}`;
}

export function getNextAdminEmployeeId(employeeIds) {
  const prefix = "SFH-ADM-";
  const pattern = /^SFH-ADM-(\d+)$/i;
  const highestNumber = employeeIds.reduce((highest, employeeId) => {
    const match = pattern.exec(String(employeeId ?? ""));
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);

  return `${prefix}${String(highestNumber + 1).padStart(3, "0")}`;
}
