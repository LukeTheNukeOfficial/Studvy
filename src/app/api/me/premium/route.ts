import { auth } from "../../../../../auth";

export const runtime = "nodejs";

function parsePremiumEmails(raw: string | undefined) {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export async function GET() {
  const session = await auth();
  const email = String(session?.user?.email ?? "").trim().toLowerCase();

  const premiumEmails = parsePremiumEmails(process.env.PREMIUM_EMAILS);
  const premium = !!email && premiumEmails.includes(email);

  return Response.json({ premium, email: email || null });
}
