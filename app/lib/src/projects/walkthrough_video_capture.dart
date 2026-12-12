import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

enum WalkthroughCaptureMode {
  photoAngles,
  videoWalkthrough,
}

class WalkthroughCoverageTracker {
  const WalkthroughCoverageTracker({
    this.elapsedSeconds = 0,
    this.minTargetSeconds = 30,
    this.maxTargetSeconds = 45,
  });

  final int elapsedSeconds;
  final int minTargetSeconds;
  final int maxTargetSeconds;

  double get progress {
    if (maxTargetSeconds <= 0) return 0;
    return (elapsedSeconds / maxTargetSeconds).clamp(0.0, 1.0);
  }

  bool get targetReached => elapsedSeconds >= minTargetSeconds;

  bool get exceededRecommended => elapsedSeconds > maxTargetSeconds;

  String get guidancePrompt {
    if (elapsedSeconds < 10) {
      return '1080p steady scan: walk slowly along the first wall';
    }
    if (elapsedSeconds < 22) {
      return 'Orbit around bed, desk, or chairs you want to move';
    }
    if (elapsedSeconds < minTargetSeconds) {
      return 'Keep 75% overlap · sweep corners & floor edges';
    }
    if (!exceededRecommended) {
      return '30–45s target reached — return to start & stop recording';
    }
    return 'Great coverage — tap Stop to export & reconstruct';
  }
}

class WalkthroughVideoUploadResult {
  const WalkthroughVideoUploadResult({
    required this.jobId,
    required this.projectId,
    required this.status,
  });

  final String jobId;
  final String projectId;
  final String status;
}

class WalkthroughVideoUploadClient {
  WalkthroughVideoUploadClient({
    required this.workerBaseUrl,
    http.Client? httpClient,
  }) : _httpClient = httpClient ?? http.Client();

  final String workerBaseUrl;
  final http.Client _httpClient;

  Future<WalkthroughVideoUploadResult> uploadWalkthroughVideo({
    required String projectId,
    required List<int> videoBytes,
    required String filename,
    required double roomLengthM,
    required double roomWidthM,
    required double ceilingHeightM,
  }) async {
    final normalizedBase = workerBaseUrl.replaceAll(RegExp(r'/+$'), '');
    final uri = Uri.parse('$normalizedBase/api/v1/reconstruct-3dgs');
    final request = http.MultipartRequest('POST', uri)
      ..fields['project_id'] = projectId
      ..fields['room_length_m'] = roomLengthM.toStringAsFixed(2)
      ..fields['room_width_m'] = roomWidthM.toStringAsFixed(2)
      ..fields['ceiling_height_m'] = ceilingHeightM.toStringAsFixed(2)
      ..files.add(
        http.MultipartFile.fromBytes(
          'video',
          videoBytes,
          filename: filename,
        ),
      );

    final streamed = await _httpClient.send(request);
    final response = await http.Response.fromStream(streamed);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception('GPU worker upload failed (${response.statusCode}): ${response.body}');
    }
    final decoded = jsonDecode(response.body) as Map<String, dynamic>;
    return WalkthroughVideoUploadResult(
      jobId: decoded['job_id'] as String,
      projectId: decoded['project_id'] as String,
      status: decoded['status'] as String,
    );
  }
}

class WalkthroughCoverageRing extends StatelessWidget {
  const WalkthroughCoverageRing({
    super.key,
    required this.tracker,
    required this.isRecording,
    required this.onToggleRecord,
    this.onUploadLastRecording,
    this.hasRecordedClip = false,
    this.isUploading = false,
  });

  final WalkthroughCoverageTracker tracker;
  final bool isRecording;
  final VoidCallback? onToggleRecord;
  final VoidCallback? onUploadLastRecording;
  final bool hasRecordedClip;
  final bool isUploading;

  @override
  Widget build(BuildContext context) {
    final ringColor = tracker.targetReached
        ? const Color(0xFF8FBF9C)
        : const Color(0xFFD6A75B);

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.68),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.white.withValues(alpha: 0.18)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          SizedBox(
            width: 48,
            height: 48,
            child: Stack(
              alignment: Alignment.center,
              children: [
                CircularProgressIndicator(
                  value: tracker.progress,
                  strokeWidth: 4.5,
                  backgroundColor: Colors.white.withValues(alpha: 0.16),
                  valueColor: AlwaysStoppedAnimation<Color>(ringColor),
                ),
                Text(
                  '${tracker.elapsedSeconds}s',
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 12,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          Flexible(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text(
                  '3D Video Walkthrough · 1080p (30–45s)',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 12.5,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  tracker.guidancePrompt,
                  style: TextStyle(
                    color: Colors.white.withValues(alpha: 0.84),
                    fontSize: 11.5,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          FilledButton.icon(
            onPressed: isUploading ? null : onToggleRecord,
            style: FilledButton.styleFrom(
              backgroundColor: isRecording ? const Color(0xFFDF8F7F) : const Color(0xFFD6A75B),
              foregroundColor: const Color(0xFF151719),
            ),
            icon: Icon(isRecording ? Icons.stop : Icons.videocam_outlined, size: 18),
            label: Text(isRecording ? 'Stop' : 'Record'),
          ),
          if (hasRecordedClip && !isRecording) ...[
            const SizedBox(width: 8),
            OutlinedButton.icon(
              onPressed: isUploading ? null : onUploadLastRecording,
              icon: const Icon(Icons.cloud_upload_outlined, size: 18),
              label: Text(isUploading ? 'Sending...' : 'Send to GPU'),
            ),
          ],
        ],
      ),
    );
  }
}
