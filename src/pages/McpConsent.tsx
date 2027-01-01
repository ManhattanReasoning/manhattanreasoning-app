import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { decideMcpConsent, getMcpConsent } from "../api";
import { Loading, LoadError, Notice } from "../components/Bits";
import { useResource } from "../useResource";

export function McpConsentPage() {
  const [params] = useSearchParams();
  const id = params.get("id") ?? "";
  if (!/^[a-zA-Z0-9_-]{43}$/.test(id)) {
    return <Notice tone="warn"><p>Invalid link. Reconnect from your app.</p></Notice>;
  }
  return <Consent key={id} id={id} />;
}

function Consent({ id }: { id: string }) {
  const request = useResource(() => getMcpConsent(id), id);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function decide(approve: boolean) {
    setBusy(true);
    try {
      const { redirect } = await decideMcpConsent(id, approve, request.data?.operate === true);
      window.location.assign(redirect);
    } catch {
      setFailed(true);
    }
  }

  if (failed) return <Notice tone="warn"><p>Reconnect from your app to try again.</p></Notice>;
  if (request.error) return <LoadError error={request.error} onRetry={() => void request.reload()} />;
  if (!request.data) return <Loading what="the connection request" />;
  return (
    <div className="narrow">
      <h1 className="page-title">Connect {request.data.client} to MRG?</h1>
      <p>Allow {request.data.client} to view active FPGA sessions for <strong>{request.data.account}</strong> for up to 30 days.</p>
      {request.data.operate && (
        <p>This also allows cloud builds, job results, FPGA programming, register reads and writes, and board release. Builds and board time use your quota.</p>
      )}
      <p>Approve only if you started this connection.</p>
      <button className="btn btn-primary" disabled={busy} onClick={() => void decide(true)}>{request.data.operate ? "Allow FPGA access" : "Allow read access"}</button>
      <button className="btn btn-quiet" disabled={busy} onClick={() => void decide(false)}>Deny</button>
    </div>
  );
}
