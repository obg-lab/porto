import { z } from "zod";
import { groups } from "./groups";

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const password = z.string().min(12).max(128);
const profile = {
  name: z.string().trim().min(1).max(100),
  email,
};
const group = z.enum(groups);

export const loginInput = z.strictObject({ email, password: z.string().min(1).max(128) });
export const credentialsInput = z.strictObject({ ...profile, password });
export const createInput = credentialsInput.extend({ group });
export const editInput = z.strictObject({ ...profile, group }).partial()
  .refine((data) => Object.keys(data).length > 0);
