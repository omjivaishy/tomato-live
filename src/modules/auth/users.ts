import { transaction } from '../../db.ts';
import { hashPassword } from './password.ts';
import type { Role } from './guard.ts';

export async function createUser(role: Role, email: string, password: string, location = { lat: 0, lng: 0 }) {
  const hash = await hashPassword(password);
  return transaction(async (db) => {
    const { rows } = await db.query(
      'INSERT INTO users (email, password_hash, role) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING id',
      [email.toLowerCase(), hash, role],
    );
    const id: string | undefined = rows[0]?.id;
    if (!id) return null;
    if (role === 'rider') await db.query('INSERT INTO riders (user_id) VALUES ($1)', [id]);
    if (role === 'restaurant') {
      await db.query('INSERT INTO restaurants (user_id, lat, lng) VALUES ($1,$2,$3)', [id, location.lat, location.lng]);
    }
    return id;
  });
}

export async function seedDemoUsers(password: string) {
  for (const role of ['customer', 'restaurant', 'rider', 'admin'] as const) {
    await createUser(role, `${role}@tomato.test`, password);
  }
}
