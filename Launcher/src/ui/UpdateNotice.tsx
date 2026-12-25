// src/ui/UpdateNotice.tsx
// The update, offered on the sign-in screen.
//
// Updating used to be possible only from Settings, and Settings is behind sign-in. That is a trap
// with no way out: when an update is what makes signing in work again (the server moved, 2026-12-25),
// the only people who needed it were the only people who could not reach it.
import { Download, RotateCw } from "lucide-react";
import { Button, ProgressIndeterminate } from "./primitives";
import { useUpdate } from "../useUpdateCheck";
import * as updater from "../updater";

export default function UpdateNotice() {
  const { state, setState } = useUpdate();
  // Only an update that failed to INSTALL is news here. A failed background check is retried quietly,
  // and has nothing to do with someone trying to sign in.
  const installFailed = state.phase === "error" && !!state.version;
  if (!installFailed && !["available", "downloading", "ready"].includes(state.phase)) return null;

  const install = () => {
    const version = state.version;
    void updater.install((s) => setState({ ...s, version: s.version ?? version }), version);
  };

  return (
    <div
      role="status"
      className="mb-6 rounded-[var(--radius-md)] border border-accent/25 bg-accent/10 px-4 py-3.5 text-sm"
    >
      {state.phase === "ready" ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-text">Nova {state.version} is installed.</p>
          <Button size="sm" icon={<RotateCw aria-hidden size={14} />} onClick={() => void updater.restart()}>
            Restart
          </Button>
        </div>
      ) : state.phase === "downloading" ? (
        <>
          <p className="text-text mb-2.5">Installing Nova {state.version}…</p>
          <ProgressIndeterminate label={`Installing Nova ${state.version}`} />
        </>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium text-text">Nova {state.version} is available</p>
            <p className="text-text-2 mt-0.5">
              {installFailed ? state.error : "Update first if you can’t sign in."}
            </p>
          </div>
          <Button size="sm" icon={<Download aria-hidden size={14} />} onClick={install}>
            {installFailed ? "Retry" : "Update"}
          </Button>
        </div>
      )}
    </div>
  );
}
