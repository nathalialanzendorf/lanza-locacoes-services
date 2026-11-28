import { randomUUID } from "node:crypto";

import { pgQuery } from "@lanza/db";

export type UserRecord = {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  createdAt: string;
  updatedAt: string;
};

export type UserPublic = Pick<UserRecord, "id" | "email" | "name" | "createdAt">;

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  created_at: Date | string;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function toPublic(user: UserRecord): UserPublic {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt,
  };
}

function rowToUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    name: row.name,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.created_at).toISOString(),
  };
}

export async function countUsers(): Promise<number> {
  const result = await pgQuery<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM lanza.users",
  );
  return Number.parseInt(result.rows[0]?.count ?? "0", 10);
}

export async function findUserByEmail(email: string): Promise<UserRecord | null> {
  const result = await pgQuery<UserRow>(
    "SELECT id, email, password_hash, name, created_at FROM lanza.users WHERE lower(email) = $1 LIMIT 1",
    [normalizeEmail(email)],
  );
  const row = result.rows[0];
  return row ? rowToUser(row) : null;
}

export async function findUserById(id: string): Promise<UserRecord | null> {
  const result = await pgQuery<UserRow>(
    "SELECT id, email, password_hash, name, created_at FROM lanza.users WHERE id = $1 LIMIT 1",
    [id],
  );
  const row = result.rows[0];
  return row ? rowToUser(row) : null;
}

export async function createUser(input: {
  email: string;
  passwordHash: string;
  name: string;
}): Promise<UserPublic> {
  const email = normalizeEmail(input.email);
  const existing = await findUserByEmail(email);
  if (existing) {
    throw new Error("E-mail já registado");
  }

  const now = new Date().toISOString();
  const user: UserRecord = {
    id: randomUUID(),
    email,
    passwordHash: input.passwordHash,
    name: input.name.trim(),
    createdAt: now,
    updatedAt: now,
  };

  await pgQuery(
    `INSERT INTO lanza.users (id, email, password_hash, name, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [user.id, user.email, user.passwordHash, user.name, user.createdAt, user.updatedAt],
  );
  return toPublic(user);
}

export async function updateUserPassword(userId: string, passwordHash: string): Promise<void> {
  const result = await pgQuery(
    `UPDATE lanza.users SET password_hash = $1, updated_at = $2 WHERE id = $3`,
    [passwordHash, new Date().toISOString(), userId],
  );
  if ((result.rowCount ?? 0) === 0) {
    throw new Error("Utilizador não encontrado");
  }
}

export function toUserPublic(user: UserRecord): UserPublic {
  return toPublic(user);
}

export function usersStorageHint(): string {
  return "postgresql:lanza.users";
}
