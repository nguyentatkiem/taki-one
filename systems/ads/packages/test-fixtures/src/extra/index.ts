import type { Push } from "./types";
import { extra_a } from "./a";
import { extra_b } from "./b";
import { extra_c } from "./c";
import { extra_d } from "./d";
import { extra_e } from "./e";
import { extra_f } from "./f";
import { extra_g } from "./g";

/** Gọi các phần dữ liệu bổ sung theo nhóm module. Thứ tự bảng: bảng mới xuất hiện lần đầu sẽ chèn sau các bảng đã có. */
export function applyExtras(push: Push, anchor: string) {
  for (const f of [extra_a, extra_b, extra_c, extra_d, extra_e, extra_f, extra_g]) f(push, anchor);
}
