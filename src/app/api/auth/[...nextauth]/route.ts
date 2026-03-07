import { handlers } from "../../../../../auth"; // eller din nuvarande korrekta import

export async function GET(req: any) {
  return handlers.GET(req);
}

export async function POST(req: any) {
  return handlers.POST(req);
}
