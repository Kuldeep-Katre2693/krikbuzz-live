import { z } from 'zod';

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const password = z.string().min(8).max(72).refine(
  (value) => new TextEncoder().encode(value).length <= 72,
  'Password must be at most 72 UTF-8 bytes',
);

export const loginSchema = z.strictObject({ email, password });
export const signupSchema = loginSchema.extend({ name: z.string().trim().min(1).max(100) });

export const roleSchema = z.enum(['fan', 'admin']);
export const publicUserSchema = z.strictObject({
  id: z.string().min(1),
  email: z.email(),
  name: z.string(),
  role: roleSchema,
});
export const authResponseSchema = z.strictObject({
  token: z.string().min(1),
  user: publicUserSchema,
});

export type Signup = z.infer<typeof signupSchema>;
export type Login = z.infer<typeof loginSchema>;
export type Role = z.infer<typeof roleSchema>;
export type PublicUser = z.infer<typeof publicUserSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
