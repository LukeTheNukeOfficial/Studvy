import OpenAI from "openai";

export const runtime = "nodejs";

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

type Flashcard = {
  front: string;
  back: string;
  topic: string;
  difficulty: 1 | 2 | 3;
};

export async function POST(req: Request) {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return Response.json(
        { error: "OPENAI_API_KEY saknas på servern" },
        { status: 500 }
      );
    }

    const body = (await req.json()) as {
      subject?: string;
      goalsText?: string;
      weakTopics?: string[];
    };

    const subject = String(body.subject ?? "").trim();
    const goalsText = String(body.goalsText ?? "").trim();
    const weakTopics = Array.isArray(body.weakTopics) ? body.weakTopics : [];

    if (!subject || !goalsText) {
      return Response.json(
        { error: "Missing subject or goalsText" },
        { status: 400 }
      );
    }

    const format = {
      type: "json_schema",
      name: "flashcards",
      strict: true,
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          cards: {
            type: "array",
            minItems: 6,
            maxItems: 18,
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                front: { type: "string" },
                back: { type: "string" },
                topic: { type: "string" },
                difficulty: { type: "integer", enum: [1, 2, 3] },
              },
              required: ["front", "back", "topic", "difficulty"],
            },
          },
        },
        required: ["cards"],
      },
    } as const;

    const result = await openai.responses.create({
      model: "gpt-5-mini",
      input: [
        {
          role: "system",
          content:
            "Du skapar korta, tydliga flashcards på svenska. Håll svaren korta och pedagogiska.",
        },
        {
          role: "user",
          content: JSON.stringify({
            subject,
            goalsText,
            weakTopics,
            rules: [
              "Front: fråga eller lucka.",
              "Back: kort svar (1–3 meningar) eller formel/regel.",
              "Om weakTopics finns: gör minst hälften på dem.",
            ],
          }),
        },
      ],
      text: { format },
    });

    // SDK-typer kan variera, så vi plockar output_text via any (stabilt i praktiken)
    const r: any = result;
    const jsonText = String(r.output_text ?? "");

    if (!jsonText) {
      return Response.json(
        { error: "AI gav tomt svar", detail: "output_text saknas" },
        { status: 500 }
      );
    }

    const parsed = JSON.parse(jsonText) as { cards: Flashcard[] };
    return Response.json(parsed);
  } catch (err: any) {
    const msg = String(err?.message ?? err);
    const isQuota = msg.includes("429") || msg.toLowerCase().includes("quota");

    return Response.json(
      {
        error: isQuota ? "AI quota/billing saknas" : "AI request failed",
        detail: msg,
      },
      { status: isQuota ? 402 : 500 }
    );
  }
}
