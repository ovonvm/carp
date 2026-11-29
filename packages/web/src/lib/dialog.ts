import { reactive } from "vue";

interface DialogState {
  open: boolean;
  kind: "prompt" | "confirm" | "choice" | "notice";
  title: string;
  message: string;
  label: string;
  value: string;
  select: "all" | "stem";
  confirmText: string;
  danger: boolean;
  choices: { value: string; label: string; danger?: boolean }[];
  resolve: ((value: string | boolean | null) => void) | null;
}

export const dialog = reactive<DialogState>({
  open: false,
  kind: "confirm",
  title: "",
  message: "",
  label: "",
  value: "",
  select: "all",
  confirmText: "",
  danger: false,
  choices: [],
  resolve: null,
});

export function promptDialog(
  title: string,
  label: string,
  initial = "",
  danger = false,
  confirmText = "",
  select: "all" | "stem" = "all",
): Promise<string | null> {
  return new Promise((resolve) => {
    Object.assign(dialog, {
      open: true,
      kind: "prompt",
      title,
      label,
      value: initial,
      select,
      message: "",
      confirmText,
      danger,
      resolve: resolve as (value: string | boolean | null) => void,
    });
  });
}

export function confirmDialog(
  title: string,
  message: string,
  confirmText = "",
  danger = false,
): Promise<boolean> {
  return new Promise((resolve) => {
    Object.assign(dialog, {
      open: true,
      kind: "confirm",
      title,
      message,
      label: "",
      value: "",
      select: "all",
      confirmText,
      danger,
      resolve: resolve as (value: string | boolean | null) => void,
    });
  });
}

export function choiceDialog(
  title: string,
  message: string,
  choices: { value: string; label: string; danger?: boolean }[],
): Promise<string | null> {
  return new Promise((resolve) => {
    Object.assign(dialog, {
      open: true,
      kind: "choice",
      title,
      message,
      label: "",
      value: "",
      select: "all",
      confirmText: "",
      danger: false,
      choices,
      resolve: resolve as (value: string | boolean | null) => void,
    });
  });
}

export function settleDialog(value: string | boolean | null): void {
  const resolve = dialog.resolve;
  dialog.open = false;
  dialog.resolve = null;
  resolve?.(value);
}

/** 提示对话框（插件等动态内容使用），只有一个「知道了」按钮。 */
export function noticeDialog(message: string, title = ""): Promise<void> {
  return new Promise((resolve) => {
    Object.assign(dialog, {
      open: true,
      kind: "notice",
      title,
      message,
      label: "",
      value: "",
      select: "all",
      confirmText: "",
      danger: false,
      choices: [],
      resolve: () => resolve(),
    });
  });
}
