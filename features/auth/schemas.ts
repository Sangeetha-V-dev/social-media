import { z } from "zod";

import { emailSchema, passwordSchema } from "@/lib/validations/common";

/**
 * Zod schemas of the auth feature. Pure and client-safe; the Server Actions and
 * Route Handlers always validate with them again.
 */

/** Optional CAPTCHA token. Passed through to Supabase Auth when a widget supplies one. */
const captchaTokenSchema = z.string().min(1).max(4096).optional();

/** Raw `next` value. It is NOT trusted here: callers pass it through `safeRedirectPath`. */
const nextSchema = z.string().max(2048).optional();

export const signUpSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(1, "Enter your name")
    .max(120, "Use at most 120 characters"),
  email: emailSchema,
  password: passwordSchema,
  captchaToken: captchaTokenSchema,
});

export const signInSchema = z.object({
  email: emailSchema,
  // Only "not empty" on sign-in: the length rule applies when a password is chosen,
  // and a too-specific message here would describe the stored password.
  password: z.string().min(1, "Enter your password").max(1024, "Password is too long"),
  captchaToken: captchaTokenSchema,
  next: nextSchema,
});

export const requestPasswordResetSchema = z.object({
  email: emailSchema,
  captchaToken: captchaTokenSchema,
});

export const updatePasswordSchema = z.object({
  password: passwordSchema,
});

export const resendVerificationSchema = z.object({
  email: emailSchema,
});

/** OAuth login providers the product has a button for (Supabase Auth provider ids). */
export const oauthProviderSchema = z.enum([
  "google",
  "github",
  "azure",
  "apple",
  "facebook",
  "linkedin_oidc",
]);

export type OAuthProvider = z.infer<typeof oauthProviderSchema>;

export const oauthSignInSchema = z.object({
  provider: oauthProviderSchema,
  next: nextSchema,
});

/** Link types the email templates and Supabase Auth can send to `/auth/confirm`. */
export const emailOtpTypeSchema = z.enum([
  "email",
  "signup",
  "recovery",
  "invite",
  "magiclink",
  "email_change",
]);

/** Query of `GET /auth/confirm`. */
export const confirmQuerySchema = z.object({
  token_hash: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[A-Za-z0-9_-]+$/),
  type: emailOtpTypeSchema,
});

/** Query of `GET /auth/callback`. */
export const callbackQuerySchema = z.object({
  code: z.string().min(1).max(2048),
});

export type SignUpInputDto = z.input<typeof signUpSchema>;
export type SignInInputDto = z.input<typeof signInSchema>;
export type RequestPasswordResetInputDto = z.input<typeof requestPasswordResetSchema>;
export type UpdatePasswordInputDto = z.input<typeof updatePasswordSchema>;
export type EmailOtpType = z.infer<typeof emailOtpTypeSchema>;
