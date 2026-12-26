import { describe, it, expect } from 'vitest';
import { stripProposalFence } from './AssistantPage';

describe('stripProposalFence', () => {
  it('strips a standalone JSON proposal code fence when hasProposals is true', () => {
    const standaloneOnly = [
      '```json',
      '{',
      '  "proposals": [',
      '    {',
      '      "action": "update_automation",',
      '      "id": "auto-exhaust",',
      '      "changes": { "threshold": 65 }',
      '    }',
      '  ]',
      '}',
      '```',
    ].join('\n');

    expect(stripProposalFence(standaloneOnly, true)).toBe('');
    expect(stripProposalFence(standaloneOnly)).toBe('');

    const withProse = [
      'Exhaust humidity has been creeping above 70% overnight. I suggest lowering the trigger threshold.',
      '',
      standaloneOnly,
    ].join('\n');

    expect(stripProposalFence(withProse, true)).toBe(
      'Exhaust humidity has been creeping above 70% overnight. I suggest lowering the trigger threshold.',
    );

    const unlabeledFence = [
      'Here is a schedule adjustment:',
      '',
      '```',
      '{"proposals": [{"action": "update_schedule", "id": "sched-light", "changes": {"enabled": false}}]}',
      '```',
    ].join('\n');

    expect(stripProposalFence(unlabeledFence, true)).toBe('Here is a schedule adjustment:');
  });

  it('preserves an earlier JSON code fence and all intervening prose before a trailing proposals fence', () => {
    const message = [
      'Here is the current telemetry snapshot:',
      '',
      '```json',
      '{',
      '  "temperature_c": 26.8,',
      '  "humidity_pct": 74.2,',
      '  "vpd_kpa": 0.91',
      '}',
      '```',
      '',
      'VPD is slightly low for mid-flower because humidity stayed elevated after lights-off.',
      'Lowering the exhaust fan setpoint should bring RH back into the 55-60% range.',
      '',
      '```json',
      '{',
      '  "proposals": [',
      '    {',
      '      "action": "update_automation",',
      '      "id": "auto-exhaust-fan",',
      '      "changes": { "threshold": 60 }',
      '    }',
      '  ]',
      '}',
      '```',
    ].join('\n');

    const expected = [
      'Here is the current telemetry snapshot:',
      '',
      '```json',
      '{',
      '  "temperature_c": 26.8,',
      '  "humidity_pct": 74.2,',
      '  "vpd_kpa": 0.91',
      '}',
      '```',
      '',
      'VPD is slightly low for mid-flower because humidity stayed elevated after lights-off.',
      'Lowering the exhaust fan setpoint should bring RH back into the 55-60% range.',
    ].join('\n');

    expect(stripProposalFence(message, true)).toBe(expected);
  });

  it('preserves earlier bash, python, and unlabeled code fences plus intervening prose before a trailing proposals fence', () => {
    const withBashAndPython = [
      'You can inspect MQTT readings directly with:',
      '',
      '```bash',
      'mosquitto_sub -h localhost -t "plantio/tent/#" -v',
      '```',
      '',
      'Or compute VPD locally using this snippet:',
      '',
      '```python',
      'svp = 0.6108 * math.exp((17.27 * temp_c) / (temp_c + 237.3))',
      'vpd = svp * (1 - rh / 100.0)',
      '```',
      '',
      'Based on those numbers, here is the recommended tweak:',
      '',
      '```json',
      '{"proposals": [{"action": "update_automation", "id": "auto-1", "changes": {"enabled": true}}]}',
      '```',
    ].join('\n');

    const expectedBashAndPython = [
      'You can inspect MQTT readings directly with:',
      '',
      '```bash',
      'mosquitto_sub -h localhost -t "plantio/tent/#" -v',
      '```',
      '',
      'Or compute VPD locally using this snippet:',
      '',
      '```python',
      'svp = 0.6108 * math.exp((17.27 * temp_c) / (temp_c + 237.3))',
      'vpd = svp * (1 - rh / 100.0)',
      '```',
      '',
      'Based on those numbers, here is the recommended tweak:',
    ].join('\n');

    expect(stripProposalFence(withBashAndPython, true)).toBe(expectedBashAndPython);

    const withUnlabeledFences = [
      'Observed payload:',
      '',
      '```',
      '{"sensor": "tent_rh", "value": 76}',
      '```',
      '',
      'Between-fence analysis that must survive stripping.',
      '',
      '```',
      '{"proposals": [{"action": "update_automation", "id": "auto-2", "changes": {"threshold": 62}}]}',
      '```',
    ].join('\n');

    const expectedUnlabeled = [
      'Observed payload:',
      '',
      '```',
      '{"sensor": "tent_rh", "value": 76}',
      '```',
      '',
      'Between-fence analysis that must survive stripping.',
    ].join('\n');

    expect(stripProposalFence(withUnlabeledFences, true)).toBe(expectedUnlabeled);
  });

  it('leaves text completely untouched when hasProposals is false, even if it contains a proposals code block', () => {
    const schemaExplanation = [
      '  To suggest changes, the assistant formats proposals like this:',
      '',
      '```json',
      '{',
      '  "proposals": [',
      '    {',
      '      "action": "update_automation",',
      '      "id": "example-id",',
      '      "changes": { "threshold": 55 }',
      '    }',
      '  ]',
      '}',
      '```',
      '',
      'No actual changes are being proposed here.  ',
    ].join('\n');

    expect(stripProposalFence(schemaExplanation, false)).toBe(schemaExplanation);
  });

  it('handles plain text, non-proposal JSON blocks, and empty strings cleanly', () => {
    const plain = 'Temperature is steady at 24.5°C and pH is 6.1 across the last 24 hours.';
    expect(stripProposalFence(plain, true)).toBe(plain);
    expect(stripProposalFence(plain, false)).toBe(plain);

    const mentionsProposalsInline =
      'You can ask me for "proposals" or include inline `{"proposals": []}` examples in plain text.';
    expect(stripProposalFence(mentionsProposalsInline, true)).toBe(mentionsProposalsInline);

    const nonProposalJsonFence = [
      'Current sensor summary:',
      '',
      '```json',
      '{"temp_c": 24.5, "ph": 6.1}',
      '```',
    ].join('\n');
    expect(stripProposalFence(nonProposalJsonFence, true)).toBe(nonProposalJsonFence);

    expect(stripProposalFence('', true)).toBe('');
    expect(stripProposalFence('', false)).toBe('');
    expect(stripProposalFence('   \n  ', true)).toBe('');
    expect(stripProposalFence('   \n  ', false)).toBe('   \n  ');
  });
});
