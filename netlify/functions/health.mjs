export default async (req) => {
  return Response.json({ status: "ok" });
};

export const config = { path: "/api/health", method: "GET" };
