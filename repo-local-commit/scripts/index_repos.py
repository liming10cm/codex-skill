"""只读检查单个 Git 仓库或 repo 工作区，不在工程中写入索引。"""

import argparse
import subprocess
import sys
from pathlib import Path


def project_paths(root):
    """仅从当前工作区的本地清单枚举子仓，保留根仓并去重。"""
    if not (root / ".repo").is_dir():
        return ["."]

    manifest = root / ".repo" / "project.list"
    paths = manifest.read_text(encoding="utf-8").splitlines()
    if (root / ".git").exists():
        paths.insert(0, ".")
    return list(dict.fromkeys(path for path in paths if path))


def status(root, relative):
    """拒绝越界和未检出的路径，避免 Git 向上查找到父仓。"""
    path = (root / relative).resolve()
    if Path(relative).is_absolute() or (path != root and root not in path.parents):
        raise ValueError("路径超出工程目录")
    if not (path / ".git").exists():
        raise ValueError("缺少 .git，请核实仓库根目录或检出状态")

    result = subprocess.run(
        ["git", "--no-optional-locks", "-c", "core.fsmonitor=false",
         "-c", "core.quotePath=false", "-C", str(path), "status",
         "--porcelain=v1", "--branch", "--untracked-files=normal",
         "--ignore-submodules=none"],
        capture_output=True, text=True, errors="replace",
    )
    if result.returncode or result.stderr:
        raise ValueError(result.stderr.strip() or "git status 失败")
    # 第一行始终是分支信息，后续行才是改动。
    return result.stdout if result.stdout.count("\n") > 1 else ""


def main():
    """汇总改动，个别子仓读取失败时继续检查并返回非零状态。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", nargs="?", default=".", type=Path)
    root = parser.parse_args().root.resolve()
    try:
        projects = project_paths(root)
    except (OSError, UnicodeError) as error:
        print(f"无法读取 repo 工程清单：{error}", file=sys.stderr)
        return 1
    if not projects:
        print("repo 工程清单为空", file=sys.stderr)
        return 1

    changed = failed = 0
    for relative in projects:
        try:
            output = status(root, relative)
        except (OSError, ValueError) as error:
            print(f"未检查 {relative}：{error}", file=sys.stderr)
            failed += 1
            continue
        if output:
            print(f"\n[{relative}]\n{output}", end="")
            changed += 1
    print(f"共 {len(projects)} 个仓库，有改动 {changed} 个，未检查 {failed} 个。")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
