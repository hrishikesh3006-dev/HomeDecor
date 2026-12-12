import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:app/src/projects/walkthrough_video_capture.dart';

void main() {
  test('WalkthroughCoverageTracker tracks 30-45s progress and prompts', () {
    const start = WalkthroughCoverageTracker(elapsedSeconds: 5);
    expect(start.targetReached, isFalse);
    expect(start.progress, closeTo(5 / 45, 0.001));
    expect(start.guidancePrompt, contains('1080p'));

    const mid = WalkthroughCoverageTracker(elapsedSeconds: 32);
    expect(mid.targetReached, isTrue);
    expect(mid.exceededRecommended, isFalse);
    expect(mid.guidancePrompt, contains('30–45s target reached'));
  });

  test('WalkthroughVideoUploadClient sends snake_case multipart payload', () async {
    late http.BaseRequest captured;
    final mockHttp = MockClient((request) async {
      captured = request;
      return http.Response(
        jsonEncode({
          'job_id': '3dgs-abc123',
          'project_id': 'proj-1',
          'status': 'created',
        }),
        200,
      );
    });

    final client = WalkthroughVideoUploadClient(
      workerBaseUrl: 'http://127.0.0.1:8000',
      httpClient: mockHttp,
    );
    final res = await client.uploadWalkthroughVideo(
      projectId: 'proj-1',
      videoBytes: [1, 2, 3, 4],
      filename: 'room.mp4',
      roomLengthM: 4.2,
      roomWidthM: 3.6,
      ceilingHeightM: 2.7,
    );

    expect(captured.url.toString(), 'http://127.0.0.1:8000/api/v1/reconstruct-3dgs');
    expect(res.jobId, '3dgs-abc123');
    expect(res.status, 'created');
  });

  testWidgets('WalkthroughCoverageRing renders timer and controls', (tester) async {
    var toggled = false;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: WalkthroughCoverageRing(
            tracker: const WalkthroughCoverageTracker(elapsedSeconds: 30),
            isRecording: false,
            hasRecordedClip: true,
            onToggleRecord: () => toggled = true,
          ),
        ),
      ),
    );

    expect(find.text('30s'), findsOneWidget);
    expect(find.text('Send to GPU'), findsOneWidget);
    await tester.tap(find.text('Record'));
    expect(toggled, isTrue);
  });
}
