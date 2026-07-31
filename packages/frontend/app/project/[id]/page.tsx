import { ProjectWorkspace } from "./ProjectWorkspace";

/**
 * Unityで開いた画面。
 *
 * URLがプロジェクトを持つ形にしてあるのは、戻るボタンで一覧に戻れるようにするためと、
 * ゆくゆく複数タブで別プロジェクトを開けるようにするための前提条件。
 * （現状のbackendは「現在のプロジェクト」を1つしか持たないため、
 * 2タブで別プロジェクトを開くと後から開いた方に奪われる。解消は別タスク）
 *
 * Next.js 16 では server component の `params` は Promise なので await して使う。
 */
export default async function ProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ProjectWorkspace projectId={id} />;
}
