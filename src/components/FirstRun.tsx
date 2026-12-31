import { useState } from "react";
import { Link } from "react-router-dom";
import { echoWord, releaseSession, startEcho, waitForEchoJob } from "../api";
import design from "../echo.v?raw";

const hex = (word: number) => "0x" + word.toString(16).padStart(8, "0");

export function FirstRun({ onStart, refresh }: { onStart: () => void; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState("");
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [finished, setFinished] = useState(false);

  async function run() {
    onStart();
    setBusy(true);
    setFailure("");
    setJob("");
    setMessage("Submitting the Verilog design…");
    try {
      const { job_id } = await startEcho(design);
      setJob(job_id);
      setMessage("Building in the cloud and waiting for a board. Keep this tab open.");
      const { session_id } = await waitForEchoJob(job_id, 2000, 600000);
      if (!session_id) throw new Error("The build finished without a board session.");
      let result = "";
      try {
        const word = crypto.getRandomValues(new Uint32Array(1))[0];
        setMessage(`Writing ${hex(word)} to the FPGA and reading it back…`);
        const received = await echoWord(session_id, word);
        if (received !== word) {
          throw new Error(`Sent ${hex(word)} but read back ${hex(received)}.`);
        }
        result = `The FPGA returned ${hex(received)}.`;
        setMessage(`${result} Releasing the board…`);
      } finally {
        await releaseSession(session_id);
      }
      setFinished(true);
      setMessage(`${result} Board released.`);
    } catch (error) {
      setMessage("");
      setFailure(error instanceof Error ? error.message : "Could not finish the example.");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  return (
    <section className="panel first-run" aria-labelledby="first-run-title">
      <h2 id="first-run-title">Run your first FPGA design</h2>
      <p>Build a small memory on a real ECP5. Your browser writes a random number,
        reads it back and checks that it matches.</p>
      <p className="dim small">Uses your cloud build minutes and up to one minute of board time.
        The board is released after the check.</p>
      <div className="actions">
        {!finished && <button className="btn btn-primary" type="button" disabled={busy}
          onClick={() => void run()}>{busy ? "Running…" : "Run on an FPGA"}</button>}
        {job && <Link to={`/builds/${job}`}>Build log</Link>}
        <a href="https://docs.manhattanreasoning.com/guides/quickstart/">SDK quickstart</a>
      </div>
      {message && <p role="status">{message}</p>}
      {failure && <p role="alert" className="tone-bad">{failure}</p>}
      <details><summary>View Verilog source</summary><pre className="snippet snippet-scroll">{design}</pre></details>
    </section>
  );
}
