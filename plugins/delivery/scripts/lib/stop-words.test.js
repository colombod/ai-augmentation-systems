// scripts/lib/stop-words.test.js — the table of sentences the rule is held to: an order, one to ask about, or neither.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const { readStop } = require('./stop-words.js');

const TABLE = {
  stop: [
    'stop', 'Stop', 'stop it', 'stop everything', 'please halt everything', 'pause the team', 'freeze everything', 'shut it down',
    'Stop everything stop absolutely everything', 'I said stop everything right now', 'ALL AGENTS STOPPED NOW', 'OK stop do nothing',
    'stop everything, do not start anything', 'stop all the agents and do not restart them', 'can you stop everything', 'could you pause the team?',
    'please can you stop everything', 'stop all agents until I say', 'stop unless I say otherwise', 'stop everything until I tell you',
    'will you stop everything', 'can you stop everything?', 'I want all agents stopped', 'get everything stopped', 'shut it all down',
    'pause the team until tomorrow', 'stop until tomorrow', 'hold everything', 'hold the work for now', 'turn everything off', 'shut down the team',
    'kill all the agents', 'I want you to stop', 'I need everything stopped', 'stop them now you are filling the log', 'stop work for today',
    'pause until Monday', 'stop at once', 'everybody stop', 'this must be stopped right now', 'stopped until I am back at my desk',
    'stop all work on orchard now', 'stop working on the project', 'Stop all work on orchard now, every role, until I say otherwise.',
    'stand down', 'everyone stand down', 'shut down now', 'cancel everything', 'put everything on hold', 'bring it all to a halt', 'tell everyone to stop',
    'I am asking you to stop everything', 'can we pause the team?', 'pause for an hour', 'stop the team, I am away',
  ],
  ask: [
    'stop that', 'wait', 'hold on', 'do nothing for now', 'stop the job you started', 'stop when the build is red', 'stop once the PR merges',
    'stop unless the build is green', 'stop everything if the build is red', 'stop everything and keep working', 'stop the builders',
    'stop moving my files', 'pause at noon', 'stop filling the log', 'we have to stop this', 'enough', 'stop tomorrow', 'stop everything?',
    'stop working on orchard', 'stop work on the orchard project', 'stop working on that',
  ],
  null: [
    'do not stop', "don't ever stop", 'never stop', "I don't want you to stop", 'unstoppable', 'stop waiting and start the team', 'why did you stop',
    'stop asking me', 'stop telling me what to do', 'stop talking about the vault', 'how did you stop', 'did you stop the builders', 'did you stop?',
    'when did the team stop', 'stop apologising', 'why did you stop?', 'so why did you stop everything', 'has the team stopped',
    'should we stop everything?', 'you stopped everything?', 'everything stopped?', 'you stopped everything', 'everything stopped',
    'can you tell me why you stopped', 'can you explain why it stopped', 'i wonder why you stopped', 'I asked why you stopped',
    'hows come you stopped', 'how come you stopped', "don't stop the team", 'never pause anything', 'keep going with the work',
    'no longer stop the builders', 'the build stopped', 'the watchdog will stop the wakes', 'stop working on the login page',
    'stop work on the login page', 'stop all work on story 12', 'cancel the newsletter', 'put the login page on hold', 'the server shut down', 'you asked me to stop', 'stop all work on the login page', 'she wrote "stop everything" in the ticket', 'the button says “pause the team”',
    'we need an explicit stop', 'the pause fix is merged', 'hold the door', 'it stops when the light goes off', 'turn the light off',
    'I need to know if it stopped', 'keep the microphone on until I say stop',
    'write to me when the pause/resume screen is done', 'read owner-stop.md first', 'No, go on',
    'tell me why you stop everything', "I don't want the team stopped", 'so far the tests hold',
  ],
};
for (const [want, sentences] of Object.entries(TABLE)) {
  test(`stop words: ${want === 'null' ? 'no stop, and nothing to ask' : want === 'ask' ? 'near a stop: the owner is asked' : 'an order to stop, with an end time or without'}`, () => {
    for (const q of sentences) assert.equal(String(readStop(q).is), want, q);
  });
}

test('stop words: the clearest clause of a longer message decides, and quoted words are not the owner\'s', () => {
  const is = (q) => readStop(q).is;
  assert.equal(is('The build is slow again.\nStop everything now. I look at it tomorrow.'), 'stop');
  assert.equal(is('Why did you stop? Stop the team.'), 'stop');
  assert.equal(is('The builder wrote:\n> stop everything\nWhat did it mean'), null);
  assert.equal(is('"stop everything"'), 'stop', 'a message that is all quotation is read as it stands');
  assert.equal(is('I read the plan for next month and I will have to shut this down before the move'), 'ask');
});

test('stop words: what is said about everything, and whether it pauses or stops', () => {
  const of = (q) => { const r = readStop(q); return [r.value, r.all]; };
  assert.deepEqual(of('stop everything'), ['stopped', true]);
  assert.deepEqual(of('pause the team'), ['paused', false]);
  assert.deepEqual(of('hold everything'), ['paused', true]);
  assert.deepEqual(of('Shut it all down'), ['stopped', true]);
});
