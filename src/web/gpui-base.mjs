import { div, h_flex, v_flex } from "./gpui-kit.mjs";

export { h_flex, v_flex };

// Native browser CSS overflow-y-scrollbar handles scrollbars visually;
// returning an invisible pointer-transparent spacer keeps declarative Scrollbar.vertical(...) calls harmless.
export const Scrollbar = {
  vertical() {
    const el = div();
    el.__vnodeData.className = "gpui-scrollbar";
    el.__vnodeData.style.pointerEvents = "none";
    return el;
  },
};
