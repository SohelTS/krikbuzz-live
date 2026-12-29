// scoreboard is the main part of the screen
export function pipClass(b) {
  if (b.wicket) return 'pip pip-w';
  if (b.extraType === 'wide' || b.extraType === 'noball') return 'pip pip-x';
  if (b.batRuns === 6) return 'pip pip-6';
  if (b.batRuns === 4) return 'pip pip-4';
  if (b.runs === 0) return 'pip pip-dot';
  return 'pip pip-run';
}

export function pipText(b) {
  if (b.wicket) return 'W';
  if (b.extraType === 'wide') return 'Wd';
  if (b.extraType === 'noball') return 'Nb';
  if (b.extraType === 'bye' || b.extraType === 'legbye') return `${b.runs}b`;
  return b.runs === 0 ? '·' : String(b.runs);
}

function pipLabel(b) {
  if (b.wicket) return `wicket, ${b.wicketType}`;
  if (b.extraType) return `${b.extraType}, ${b.runs} run${b.runs === 1 ? '' : 's'}`;
  return b.runs === 0 ? 'dot ball' : `${b.runs} run${b.runs === 1 ? '' : 's'}`;
}

function OverStrip({ balls, over }) {
  // It show every delivery of the over in progress. Slots fill up to 6 legal balls; wides and no-balls add extra pips.
  const current = balls.filter((b) => b.over === over && b.innings === balls[balls.length - 1]?.innings);
  const legal = current.filter((b) => b.legal).length;
  const empty = Math.max(0, 6 - legal);
  return (
    <ol className="strip" aria-label={`Over ${over}, ${legal} of 6 legal balls bowled`}>
      {current.map((b) => (
        <li key={b.seq} className={pipClass(b)} aria-label={pipLabel(b)}>{pipText(b)}</li>
      ))}
      {Array.from({ length: empty }, (_, i) => (
        <li key={`e${i}`} className="pip pip-empty" aria-hidden="true" />
      ))}
    </ol>
  );
}

export default function Scoreboard({ match, balls, status, inningsResult }) {
  const { score, battingTeam, innings } = match;
  const last = balls[balls.length - 1];
  // The over in progress. If the last ball closed its over, show the next (empty) one.
  // const shownOver = last ? (last.overComplete && !last.inningsEnd ? last.over + 1 : last.over) : match.over;
    const shownOver = last ? last.over : match.over;
  const r = match.target != null ? Math.max(0, match.target - score.runs) : null;
  const ballsLeft = match.oversPerInnings * 6 - score.legalBalls;

  return (
    <section className="board" aria-label="Scoreboard">
      <div className="board-top">
        <p className="team">{battingTeam}</p>
        <p className={`pill pill-${status}`} role="status">
          {status === 'live' ? 'Live' : status === 'reconnecting' ? 'Reconnecting…' : status === 'connecting' ? 'Connecting…' : status === 'error' ? 'Offline' : 'Loading'}
        </p>
      </div>
      <p className="score" aria-label={`${battingTeam} ${score.runs} for ${score.wickets}`}>
        <span className="runs">{score.runs}</span>
        <span className="slash">/</span>
        <span className="wkts">{score.wickets}</span>
      </p>
      <p className="meta">
        <span>{score.overs} overs of {match.oversPerInnings}</span>
        <span>Run rate {score.runRate.toFixed(2)}</span>
        <span>Innings {innings}</span>
      </p>
      {r != null && (
        <p className="chase">
          {r > 0 ? `Need ${r} from ${ballsLeft} balls (target ${match.target})` : `Target ${match.target} reached`}
        </p>
      )}
      {inningsResult && (
        <p className="result" role="status">
          Innings {inningsResult.innings} ended on {inningsResult.score.runs}/{inningsResult.score.wickets}
          {inningsResult.result ? `. ${inningsResult.result}.` : '. Next innings starts with the next ball.'}
        </p>
      )}
      <OverStrip balls={balls} over={shownOver} />
    </section>
  );
}
