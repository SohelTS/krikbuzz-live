// Fictional teams so the demo never depends on real players or a real data feed.
export const TEAMS = {
  A: {
    name: 'Royal Challengers Bengaluru',
    short: 'RCB',
    players: [
      'Aarav Kulkarni', 'Rohan Deshmukh', 'Vihaan Joshi', 'Kabir Shaikh', 'Ishaan Patil', 'Arjun Bhosale',
      'Sameer Naik', 'Dev Gokhale', 'Yash More', 'Tanmay Phadke', 'Omkar Jadhav',
    ],
  },
  B: {
    name: 'Sunrisers Hyderabad',
    short: 'SRH',
    players: [
      'Rahul Chauhan', 'Karan Malhotra', 'Aditya Sethi', 'Manav Bhatia', 'Nikhil Arora', 'Vivek Taneja',
      'Harsh Kapoor', 'Siddharth Anand', 'Pranav Khanna', 'Ankit Bajaj', 'Dhruv Gill',
    ],
  },
};

/** Odd innings: team A bats. Even innings: team B bats. */
export function teamsFor(innings) {
  return innings % 2 === 1 ? { batting: TEAMS.A, bowling: TEAMS.B } : { batting: TEAMS.B, bowling: TEAMS.A };
}

/** The last five players of the bowling side bowl in rotation, one over each in turn. */
export function bowlerFor(bowlingTeam, over) {
  return bowlingTeam.players[6 + ((over - 1) % 5)];
}

export function allPlayerNames() {
  return [...TEAMS.A.players, ...TEAMS.B.players];
}
