import { div, h_flex, v_flex } from "./gpui-kit.mjs";

export { h_flex, v_flex };

// Native browser CSS overflow-y-scrollbar handles scrollbars visually;
// returning an invisible spacer keeps declarative Scrollbar.vertical(...) calls harmless.
export const Scrollbar = {
  vertical() {
    return div();
  },
};
