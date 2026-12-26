import type { HostSnapshot } from '../../../packages/contracts/src/index';

type WorkArea = { x: number; y: number; width: number; height: number };

export function initialWindow(area: WorkArea, panel: boolean) {
  const minWidth = Math.min(panel ? 360 : 760, area.width);
  const minHeight = Math.min(520, area.height);
  const width = Math.max(minWidth, Math.min(panel ? 420 : 1180, area.width - 32));
  const height = Math.max(minHeight, Math.min(panel ? 620 : 800, area.height - 32));
  return {
    width,
    height,
    minWidth,
    minHeight,
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.floor((area.height - height) / 2),
  };
}

type InteractiveWindow = { id: number; focused: boolean; visible: boolean };

// A request stays in the window that received it while the user switches focus
// (e.g. to copy text). Hiding that window lets the other one take over.
export class WindowPrompts {
  private key?: string;
  private owner?: number;

  get pending() {
    return this.key !== undefined;
  }

  forWindow(state: HostSnapshot, windows: InteractiveWindow[], requester: number) {
    // Trust UI takes visual priority. Keep the window of an interrupted editor
    // so a temporary focus change can't discard the user's draft.
    const key =
      state.pendingExtensionUi?.[0]?.id ??
      state.projectTrustRequests?.[0]?.id ??
      state.extensionUi?.notifications.at(-1)?.id;
    if (!key) {
      this.key = this.owner = undefined;
      return state;
    }
    const visible = windows.filter((w) => w.visible);
    if (this.key !== key || !visible.some((w) => w.id === this.owner)) {
      this.key = key;
      this.owner = (visible.find((w) => w.focused) ?? visible[0])?.id;
    }
    if (requester === this.owner) return state;
    return {
      ...state,
      pendingExtensionUi: [],
      projectTrustRequests: [],
      extensionUi: state.extensionUi && { ...state.extensionUi, notifications: [] },
    };
  }
}
