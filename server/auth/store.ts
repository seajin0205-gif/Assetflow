import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PAPER_CASH_CENTS, transact } from "../orders/db";
import { hashPassword } from "./passwords";

export const DEV_DEMO_EMAIL = "demo@local";

export class AuthConflict extends Error {
  constructor() {
    super("unique");
    this.name = "AuthConflict";
  }
}

export class DemoAccountOwnedError extends Error {
  constructor() {
    super("demo account already has an owner");
    this.name = "DemoAccountOwnedError";
  }
}

export type UserRecord = {
  id: string;
  email: string;
  passwordHash: string;
};

export type SessionRecord = {
  id: string;
  userId: string;
  expiresAt: string;
};

type UserSql = {
  id: string;
  email: string;
  password_hash: string;
};

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const message = "message" in error ? String(error.message) : "";
  return message.includes("UNIQUE constraint failed");
}

export function findUserByEmail(
  db: DatabaseSync,
  email: string,
): UserRecord | null {
  const row = db
    .prepare(
      `SELECT id, email, password_hash FROM users WHERE email = ?`,
    )
    .get(email) as UserSql | undefined;
  return row ? mapUser(row) : null;
}

export function findUserById(db: DatabaseSync, userId: string): UserRecord | null {
  const row = db
    .prepare(`SELECT id, email, password_hash FROM users WHERE id = ?`)
    .get(userId) as UserSql | undefined;
  return row ? mapUser(row) : null;
}

export function findAccountIdForUser(
  db: DatabaseSync,
  userId: string,
): string | null {
  const row = db
    .prepare(`SELECT id FROM accounts WHERE user_id = ?`)
    .get(userId) as { id: string } | undefined;
  return row?.id ?? null;
}

export function insertRegisteredUser(
  db: DatabaseSync,
  input: { email: string; passwordHash: string },
): { userId: string; accountId: string } {
  const userId = randomUUID();
  const accountId = randomUUID();
  const createdAt = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO users (id, email, password_hash, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(userId, input.email, input.passwordHash, createdAt);
    db.prepare(
      `INSERT INTO accounts (id, cash_cents, reserved_cash_cents, version, user_id)
       VALUES (?, ?, 0, 0, ?)`,
    ).run(accountId, PAPER_CASH_CENTS, userId);
  } catch (error) {
    if (isUniqueViolation(error)) throw new AuthConflict();
    throw error;
  }
  return { userId, accountId };
}

export function insertSession(
  db: DatabaseSync,
  input: { userId: string; secretHash: string; expiresAt: string },
): void {
  db.prepare(
    `INSERT INTO sessions (id, user_id, secret_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    input.userId,
    input.secretHash,
    input.expiresAt,
    new Date().toISOString(),
  );
}

export function takeValidSession(
  db: DatabaseSync,
  secretHash: string,
  now = Date.now(),
): SessionRecord | null {
  const row = db
    .prepare(
      `SELECT id, user_id, expires_at FROM sessions WHERE secret_hash = ?`,
    )
    .get(secretHash) as
    | { id: string; user_id: string; expires_at: string }
    | undefined;
  if (!row) return null;
  if (Date.parse(row.expires_at) <= now) {
    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(row.id);
    return null;
  }
  return { id: row.id, userId: row.user_id, expiresAt: row.expires_at };
}

export function deleteSession(db: DatabaseSync, secretHash: string): void {
  db.prepare(`DELETE FROM sessions WHERE secret_hash = ?`).run(secretHash);
}

/**
 * Links the seeded demo account to a dev-only user. Other unowned accounts
 * are left alone. Production never calls this.
 */
export async function claimDevDemoAccount(
  db: DatabaseSync,
): Promise<{ userId: string; accountId: string }> {
  return transact(db, async () => {
    let user = findUserByEmail(db, DEV_DEMO_EMAIL);
    if (!user) {
      const passwordHash = await hashPassword(
        randomUUID() + randomUUID(),
      );
      const userId = randomUUID();
      try {
        db.prepare(
          `INSERT INTO users (id, email, password_hash, created_at)
           VALUES (?, ?, ?, ?)`,
        ).run(userId, DEV_DEMO_EMAIL, passwordHash, new Date().toISOString());
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
      user = findUserByEmail(db, DEV_DEMO_EMAIL);
      if (!user) throw new Error("dev demo user was not created");
    }

    const account = db
      .prepare(`SELECT user_id FROM accounts WHERE id = 'demo'`)
      .get() as { user_id: string | null } | undefined;
    if (!account) throw new Error("dev demo account is missing");
    if (account.user_id && account.user_id !== user.id) {
      throw new DemoAccountOwnedError();
    }
    if (!account.user_id) {
      const updated = db
        .prepare(
          `UPDATE accounts SET user_id = ? WHERE id = 'demo' AND user_id IS NULL`,
        )
        .run(user.id);
      if (Number(updated.changes) !== 1) throw new DemoAccountOwnedError();
    }
    return { userId: user.id, accountId: "demo" };
  });
}

function mapUser(row: UserSql): UserRecord {
  return { id: row.id, email: row.email, passwordHash: row.password_hash };
}
