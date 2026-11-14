// 配っている画面の版（next.config.ts の NEXT_PUBLIC_UB_BUILD）。開いている画面が自分の版と比べる
// 本番では作った時点の値で固まるが、作り直せば新しい版の値になるので、比べるにはそれで足りる
export async function GET() {
  return Response.json(
    { build: process.env.NEXT_PUBLIC_UB_BUILD ?? "" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
