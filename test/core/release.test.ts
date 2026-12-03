import { describe, expect, it } from "vitest";
import { changelogSection, commitLevel, nextVersion } from "../../scripts/release.mjs";

describe("commitLevel", () => {
  it("reads the type of a Conventional Commit", () => {
    expect(commitLevel("feat: add a search")).toBe("minor");
    expect(commitLevel("fix: keep the zoom")).toBe("patch");
    expect(commitLevel("perf: lay out faster")).toBe("patch");
    expect(commitLevel("feat(graph): center on a node")).toBe("minor");
  });

  it("does not release for the other types or for a free-form message", () => {
    for (const message of ["docs: update", "chore: deps", "test: x", "refactor: y", "Ajoute une recherche"]) {
      expect(commitLevel(message)).toBe("none");
    }
  });

  it("detects a breaking change by `!` or by a footer", () => {
    expect(commitLevel("feat!: new format")).toBe("major");
    expect(commitLevel("fix(core)!: new format")).toBe("major");
    expect(commitLevel("refactor: x\n\nBREAKING CHANGE: the format changed")).toBe("major");
  });
});

describe("nextVersion", () => {
  it("returns null when no commit calls for a release", () => {
    expect(nextVersion("0.0.1", ["docs: a", "chore: b", "Ajoute c"])).toBeNull();
    expect(nextVersion("0.0.1", [])).toBeNull();
  });

  it("applies the highest level", () => {
    expect(nextVersion("1.2.3", ["fix: a"])).toBe("1.2.4");
    expect(nextVersion("1.2.3", ["fix: a", "feat: b", "docs: c"])).toBe("1.3.0");
    expect(nextVersion("1.2.3", ["feat: a", "fix!: b"])).toBe("2.0.0");
  });

  it("raises only the minor for a breaking change while in 0.x", () => {
    expect(nextVersion("0.2.5", ["feat!: a"])).toBe("0.3.0");
    expect(nextVersion("0.2.5", ["feat: a"])).toBe("0.3.0");
  });
});

describe("changelogSection", () => {
  it("groups the commits that call for a release and skips the others", () => {
    const section = changelogSection("0.2.0", "2026-01-02", [
      { hash: "a1", message: "feat(graph): add a search" },
      { hash: "b2", message: "fix: keep the zoom" },
      { hash: "c3", message: "perf: lay out faster" },
      { hash: "d4", message: "docs: update" },
      { hash: "e5", message: "Ajoute une recherche" },
    ]);
    expect(section).toBe(
      [
        "## [0.2.0] - 2026-01-02",
        "### Features\n\n- **graph:** add a search (a1)",
        "### Bug fixes\n\n- keep the zoom (b2)",
        "### Performance\n\n- lay out faster (c3)",
      ].join("\n\n") + "\n",
    );
  });

  it("lists a breaking change first, with its footer", () => {
    const section = changelogSection("1.0.0", "2026-01-02", [
      { hash: "a1", message: "feat: x" },
      { hash: "b2", message: "refactor: y\n\nBREAKING CHANGE: the format changed" },
      { hash: "c3", message: "fix!: z" },
    ]);
    expect(section).toContain("### ⚠ Breaking changes\n\n- y (b2): the format changed\n- z (c3)\n\n### Features");
  });
});
