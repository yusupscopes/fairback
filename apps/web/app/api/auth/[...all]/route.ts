import { getServer } from "@/lib/server";

const handle = async (request: Request) =>
  (await getServer()).auth.handler(request);

export { handle as GET, handle as POST };
