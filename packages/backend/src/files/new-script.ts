import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// Project パネルの「新規作成 → C# スクリプト」。Unity の Create > C# Script と同じ雛形を書く。
// クラス名はファイル名と同じにする（Unity が MonoBehaviour を見つけられるように）
// ---------------------------------------------------------------------------

const TEMPLATE = (cls: string) => `using System.Collections;
using System.Collections.Generic;
using UnityEngine;

public class ${cls} : MonoBehaviour
{
    // Start is called before the first frame update
    void Start()
    {
        
    }

    // Update is called once per frame
    void Update()
    {
        
    }
}
`;

/** dir（Assets/ の下のフォルダ）に name のスクリプトを書く。返すのはプロジェクトの中のパス */
export function writeNewScript(projectRoot: string, dir: string, name: string): string {
  const rel = dir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!(rel === "Assets" || rel.startsWith("Assets/")) || rel.split("/").includes("..")) {
    throw new Error(`Not a folder under Assets/: ${dir}`);
  }
  const absDir = path.join(projectRoot, rel);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) throw new Error(`No such folder: ${dir}`);
  // クラス名に使えない文字を落とす（先頭が数字なら _ を付ける）
  let cls = name.replace(/\.cs$/i, "").replace(/[^A-Za-z0-9_]/g, "");
  if (!cls) cls = "NewBehaviourScript";
  if (/^[0-9]/.test(cls)) cls = `_${cls}`;
  let file = path.join(absDir, `${cls}.cs`);
  for (let i = 1; fs.existsSync(file); i++) file = path.join(absDir, `${cls}${i}.cs`);
  const finalCls = path.basename(file, ".cs");
  fs.writeFileSync(file, TEMPLATE(finalCls));
  return path.relative(projectRoot, file).replace(/\\/g, "/");
}
