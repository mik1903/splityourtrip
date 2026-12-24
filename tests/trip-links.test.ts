import { tripLinkPath } from '../src/services/tripLinks';

describe('QA-14 nested trip URLs', () => {
  test.each(['trip/Ab1', 'trip/Ab1/settings', 'trip/Ab1/info', 'trip/Ab1/add', 'trip/Ab1/expense/B2'])(
    'leaves %s to Expo Router without falling back to the feed', path => {
      for (const prefix of ['splityourtrip://', 'splityourtrip:///', 'https://splityourtrip.app/', 'exp://localhost:8081/--/']) {
        expect(tripLinkPath(prefix + path + '/?tab=members&prefillDescription=friends%20trips#top')).toBe(path);
      }
    });
  test.each(['splityourtrip://join/ABC', 'splityourtrip://friends?next=/trip/x/info',
    'splityourtrip://trip/x/expense/', 'splityourtrip://trip/x/additional', 'splityourtrip://trip//settings/info',
    'splityourtrip://trip/x/settings/other'])('ignores other or incomplete paths %s', url => {
    expect(tripLinkPath(url)).toBeUndefined();
  });
});
