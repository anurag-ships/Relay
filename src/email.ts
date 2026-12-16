/* Outgoing email, used only for lead alerts and for confirming the address they go to.
   Sent over SMTP with Nodemailer, so any provider works: Zoho, Google Workspace, Brevo, Amazon SES,
   Resend's SMTP and others (RELAY_SMTP_URL, RELAY_EMAIL_FROM). Plain text only: answers are
   untrusted, so no HTML is ever built from them. A slow or failing server never breaks a
   submission: sending gives up after 5 seconds and errors are only logged. */

import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import type { Config } from "./config.js";

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  /** Where replies go, e.g. the lead's own address so the creator can answer by replying. */
  replyTo?: string;
  /** One-click unsubscribe link (RFC 8058), for alert emails. */
  unsubscribeUrl?: string;
}

export interface Mailer {
  send(email: OutgoingEmail): Promise<boolean>;
}

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim();
const TIMEOUT_MS = 5000;

/** The message Nodemailer is given. Exported for tests. */
export function smtpMessage(from: string, email: OutgoingEmail) {
  return {
    from,
    to: email.to,
    subject: oneLine(email.subject).slice(0, 200),
    text: email.text,
    ...(email.replyTo && { replyTo: email.replyTo }),
    ...(email.unsubscribeUrl && {
      headers: { "List-Unsubscribe": `<${email.unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    }),
    // Never read local files or fetch URLs while building a message.
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/** Connection settings from an smtp:// or smtps:// URL. Throws on anything else. */
export function smtpOptions(smtpUrl: string) {
  const u = new URL(smtpUrl);
  if (u.protocol !== "smtp:" && u.protocol !== "smtps:") throw new Error("RELAY_SMTP_URL must start with smtp:// or smtps://");
  const secure = u.protocol === "smtps:";
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : secure ? 465 : 587,
    secure,
    ...(u.username && { auth: { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } }),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/**
 * SMTP sender. `smtpUrl` is like smtps://user:password@smtp.example.com:465 (or smtp://…:587 for
 * STARTTLS); a password with special characters must be URL-encoded.
 */
export function smtpMailer(smtpUrl: string, from: string, transport?: Transporter): Mailer {
  const t = transport ?? nodemailer.createTransport(smtpOptions(smtpUrl));
  return {
    async send(email) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          t.sendMail(smtpMessage(from, email)),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS);
          }),
        ]);
        return true;
      } catch (err) {
        // The message only: never the SMTP URL, which holds the password.
        console.warn(`email: sending failed (${(err as Error).message.slice(0, 120)})`);
        return false;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** The mailer the config asks for, or none when email isn't set up. */
export function mailerFor(config: Pick<Config, "smtpUrl" | "emailFrom">): Mailer | undefined {
  if (!config.smtpUrl || !config.emailFrom) return undefined;
  try {
    return smtpMailer(config.smtpUrl, config.emailFrom);
  } catch (err) {
    // A mistyped setting turns email off instead of taking the whole site down.
    console.warn(`email: off, RELAY_SMTP_URL is not usable (${(err as Error).message.slice(0, 80)})`);
    return undefined;
  }
}
