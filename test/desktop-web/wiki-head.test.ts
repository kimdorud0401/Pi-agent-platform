import assert from "node:assert/strict";
import { test } from "node:test";
import { wikiView } from "../../desktop/web/src/wiki-head.ts";

test("wikiView: 머리를 떼고 description을 첫 제목 바로 아래 한 문단으로, 첫 제목이 없으면 맨 위", () => {
  assert.equal(wikiView("---\ntype: issue\ntitle: 진공 누설\ndescription: 씰 교체 후 해결.\n---\n# 진공 누설\n본문\n"), "# 진공 누설\n\n씰 교체 후 해결.\n\n본문\n");
  assert.equal(wikiView("---\ndescription: \"따옴표\"\n---\n본문만\n"), "따옴표\n\n본문만\n");
  assert.equal(wikiView("---\ntype: topic\n---\n# 제목\n"), "# 제목\n"); // no description
  assert.equal(wikiView("\uFEFF---\r\ndescription: d\r\n---\r\n# 제목\r\n본문\r\n"), "# 제목\n\nd\n\n본문\r\n");
  assert.equal(wikiView("---\ndescription: 닫히지 않음\n# 제목\n"), "---\ndescription: 닫히지 않음\n# 제목\n"); // not a header: shown as it is
  assert.equal(wikiView("# 머리 없는 페이지\n"), "# 머리 없는 페이지\n");
});
