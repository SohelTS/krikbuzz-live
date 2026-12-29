import { pipClass, pipText } from './Scoreboard.jsx';

function outcome(b) {
  if (b.wicket) return `Wicket: ${b.dismissed} ${b.wicketType}`;
  if (b.extraType === 'wide') return 'Wide';
  if (b.extraType === 'noball') return b.batRuns ? `No-ball and ${b.batRuns} off the bat` : 'No-ball';
  if (b.extraType === 'bye') return 'Bye';
  if (b.extraType === 'legbye') return 'Leg bye';
  if (b.batRuns === 6) return 'Six';
  if (b.batRuns === 4) return 'Four';
  return b.runs === 0 ? 'Dot ball' : `${b.runs} run${b.runs === 1 ? '' : 's'}`;
}

export default function BallFeed({ balls, status }) {
  if (balls.length === 0) {
    return (
      <p className="empty">
        {status === 'loading' || status === 'connecting' ? 'Loading the match…' : 'No balls yet. The first delivery will appear here the moment it is bowled.'}
      </p>
    );
  }
  const newestFirst = [...balls].reverse().slice(0, 40);
  return (
    <ol className="feed" aria-label="Ball by ball">
      {newestFirst.map((b) => (
        <li key={b.seq} className={`ball${b.wicket ? ' ball-wicket' : ''}`}>
          <span className={pipClass(b)} aria-hidden="true">{pipText(b)}</span>
          <div className="ball-body">
            <p className="ball-head">
              <strong>{b.label}</strong> {b.bowler} to {b.batter}: {outcome(b)}
            </p>
            <p className={`ball-comm${b.commentary ? '' : ' ball-comm-wait'}`}>
              {b.commentary || 'Commentary on the way…'}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
