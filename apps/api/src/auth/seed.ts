import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { hashPassword } from './password.js';

/** Cria o usuário admin só quando não existe nenhum usuário. Nunca altera senha existente. */
export async function seedAdmin(
  db: Db,
  config: Pick<Config, 'adminUsername' | 'adminPassword'>,
): Promise<void> {
  const existing = await db.select({ id: users.id }).from(users).limit(1);
  if (existing.length > 0) return;
  const passwordHash = await hashPassword(config.adminPassword);
  await db
    .insert(users)
    .values({ username: config.adminUsername, passwordHash })
    .onConflictDoNothing();
}
