import { z } from "zod";
import { credentialsInput } from "../identity/input";
import { groups } from "../identity/groups";
import { invitationStatuses } from "./status";

const { email, name, password } = credentialsInput.shape;

export const invitationInput = z.strictObject({ email, group: z.enum(groups).default("member") });
export const listInvitationsInput = z.strictObject({
  status: z.enum(invitationStatuses).optional(),
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().min(1).max(100)).optional(),
  cursor: z.string().min(1).max(1024).optional(),
});
export const acceptInput = z.object({ name, password });
export const newPasswordInput = password;
export const emailInput = email;

export const invalidFields = <Field extends string>(error: z.ZodError) =>
  [...new Set(error.issues.map((issue) => issue.path[0] as Field))];
