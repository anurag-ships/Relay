/* Outgoing email, used only for lead alerts and for confirming the address they go to.
   Sent through Resend's HTTP API (RELAY_RESEND_API_KEY, RELAY_EMAIL_FROM). Plain text only:
   answers are untrusted, so no HTML is ever built from them. A slow or failing provider never
   breaks a submission: calls time out after 4 seconds and errors are only logged. */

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

export function resendMailer(apiKey: string, from: string, fetchImpl: typeof fetch = (...a) => fetch(...a)): Mailer {
  return {
    async send(email) {
      const body: Record<string, unknown> = {
        from,
        to: [email.to],
        subject: oneLine(email.subject).slice(0, 200),
        text: email.text,
        ...(email.replyTo && { reply_to: email.replyTo }),
        ...(email.unsubscribeUrl && {
          headers: { "List-Unsubscribe": `<${email.unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        }),
      };
      try {
        const res = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", "user-agent": "Relay/1" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) console.warn(`email: provider answered HTTP ${res.status}`);
        return res.ok;
      } catch (err) {
        console.warn(`email: sending failed (${(err as Error).name})`);
        return false;
      }
    },
  };
}

/** The mailer the config asks for, or none when email isn't set up. */
export function mailerFor(config: Pick<Config, "resendApiKey" | "emailFrom">, fetchImpl?: typeof fetch): Mailer | undefined {
  return config.resendApiKey && config.emailFrom ? resendMailer(config.resendApiKey, config.emailFrom, fetchImpl) : undefined;
}
