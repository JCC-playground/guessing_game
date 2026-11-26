import { simulateQuiz } from './quiz-simulation.js';

try {
  await simulateQuiz({
    origin: process.argv[2],
    staged: true,
    onRoom(room) { process.send({ room }); },
  });
  process.send({ passed: true });
} catch (error) {
  process.send({ error: error.message });
  console.error(error);
  process.exitCode = 1;
}
