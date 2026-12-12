import { Router } from "express";
import bcrypt from "bcryptjs";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { clearSession, issueSession, requireAuth, userIdOf, type AuthedRequest } from "../auth.js";

export const authRouter = Router();

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

// A real hash of a random string, compared against when the email is unknown.
const DUMMY_HASH = bcrypt.hashSync(Math.random().toString(36), 12);

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

authRouter.post("/signup", authLimiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    return;
  }
  const { email, password } = parsed.data;
  const hash = await bcrypt.hash(password, 12);
  const result = await pool.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id, email",
    [email, hash],
  );
  if (result.rowCount === 0) {
    res.status(409).json({ error: "An account with this email already exists" });
    return;
  }
  issueSession(res, result.rows[0].id);
  res.status(201).json({ user: result.rows[0] });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid email or password" });
    return;
  }
  const { email, password } = parsed.data;
  const result = await pool.query("SELECT id, email, password_hash FROM users WHERE email = $1", [email]);
  const user = result.rows[0];
  // Compare against a dummy hash when the user doesn't exist, so timing doesn't reveal which emails are registered.
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }
  issueSession(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
});

authRouter.post("/logout", (_req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const userId = userIdOf(req);
  const result = await pool.query("SELECT id, email FROM users WHERE id = $1", [userId]);
  if (!result.rows[0]) {
    clearSession(res);
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  res.json({ user: result.rows[0] });
});

/** Deleting the account removes every document, chunk, file and chat (ON DELETE CASCADE + file cleanup). */
authRouter.delete("/me", requireAuth, async (req, res) => {
  const userId = userIdOf(req);
  const { removeUserFiles } = await import("../storage.js");
  await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  await removeUserFiles(userId);
  clearSession(res);
  res.json({ ok: true });
});
