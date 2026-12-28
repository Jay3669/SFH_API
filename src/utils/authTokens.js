import jwt from "jsonwebtoken";

export function createAuthTokens(user) {
  const subject = String(user.id);
  const claims = { sub: subject, role: user.role };
  const token = jwt.sign(claims, process.env.JWT_ACCESS_SECRET, {
    expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || "8h",
  });
  const refreshToken = jwt.sign(
    { ...claims, tokenType: "refresh" },
    process.env.JWT_REFRESH_SECRET || process.env.JWT_ACCESS_SECRET,
    { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "30d" },
  );
  return { token, refreshToken };
}

export function verifyRefreshToken(value) {
  return jwt.verify(
    value,
    process.env.JWT_REFRESH_SECRET || process.env.JWT_ACCESS_SECRET,
  );
}
