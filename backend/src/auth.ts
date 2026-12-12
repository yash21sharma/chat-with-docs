import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "./config.js";

export const SESSION_COOKIE = "session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export interface AuthedRequest extends Request {
  userId: string;
}

export function issueSession(res: Response, userId: string): void {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: SESSION_TTL_SECONDS, algorithm: "HS256" });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    maxAge: SESSION_TTL_SECONDS * 1000,
    path: "/",
  });
}

export function clearSession(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/**
 * Every data route sits behind this. It is the only place a user id comes from:
 * handlers never read a user id from the body, query or path.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] }) as jwt.JwtPayload;
    if (typeof payload.sub !== "string") throw new Error("bad token");
    (req as AuthedRequest).userId = payload.sub;
    next();
  } catch {
    clearSession(res);
    res.status(401).json({ error: "Session expired, please sign in again" });
  }
}

/** The authenticated user's id. Only valid behind requireAuth. */
export function userIdOf(req: Request): string {
  const id = (req as Partial<AuthedRequest>).userId;
  if (!id) throw new Error("userIdOf called on an unauthenticated request");
  return id;
}
