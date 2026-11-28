import { eq } from 'drizzle-orm';
import { hashPassword } from '../auth/password.js';
import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { sessions, users } from '../db/schema.js';

const novaSenha = process.argv[2];
if (!novaSenha) {
  console.error('Uso: npm run set-password -- <novaSenha>  (em apps/api; no Docker: docker compose exec api npm run set-password -- <novaSenha>)');
  process.exit(1);
}

const config = loadConfig(process.env);
const { db, sql } = createDb(config.databaseUrl);
try {
  const all = await db.select({ id: users.id, username: users.username }).from(users);
  if (all.length !== 1) {
    console.error(`Esperado exatamente 1 usuário, encontrado ${all.length}.`);
    process.exitCode = 1;
  } else {
    const user = all[0]!;
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(novaSenha) })
      .where(eq(users.id, user.id));
    await db.delete(sessions).where(eq(sessions.userId, user.id));
    console.log(`Senha de "${user.username}" atualizada; sessões antigas invalidadas.`);
  }
} finally {
  await sql.end();
}
