import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:camera/camera.dart' as camera;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import 'src/api/backend_bindings.dart';
import 'src/auth/auth_repository.dart';
import 'src/firebase/firebase_app_bootstrap.dart';
import 'src/projects/capture_angle_demos.dart';
import 'src/projects/guided_capture_session_section.dart';
import 'src/projects/project_api.dart';
import 'src/projects/walkthrough_video_capture.dart';

const _ink = Color(0xFFF8F8F5);
const _muted = Color(0xFFA7ADB0);
const _dim = Color(0xFF6E7378);
const _paper = Color(0xFF050505);
const _panel = Color(0xFF0B0D0F);
const _border = Color(0x244B6277);
const _borderStrong = Color(0x3A8292A0);
const _primary = Color(0xFF8FB4FF);
const _success = Color(0xFF80C7C2);
const _warning = Color(0xFFD49A5C);
const _danger = Color(0xFFE08B82);
const _captureAspectRatio = 16 / 9;
const _captureResolutionPreset = camera.ResolutionPreset.veryHigh;
const _captureFallbackResolutionPreset = camera.ResolutionPreset.high;
const _captureResolutionLabel = '1080p';
const _captureScreenOrientation = DeviceOrientation.landscapeLeft;
const _captureScreenOrientations = <DeviceOrientation>[
  _captureScreenOrientation,
];
const _systemManagedScreenOrientations = <DeviceOrientation>[];

typedef RoomForgeProjectApiFactory =
    ProjectApi Function(
      FirebaseAppBootstrapResult bootstrap,
      AuthSession session,
    );
typedef RoomForgeAvailableCameras =
    Future<List<camera.CameraDescription>> Function();

final _requiredGuidedCaptureRoles = defaultGuidedCaptureRoles
    .where((role) => role.required)
    .toList(growable: false);
final _requiredGuidedCaptureRoleIds = _requiredGuidedCaptureRoles
    .map((role) => role.id)
    .toSet();
final _pendingCaptureDraftsByProject =
    <String, Map<String, _PendingCaptureDraft>>{};

final _bootstrapProvider = Provider<FirebaseAppBootstrapResult>((ref) {
  throw UnimplementedError(
    'FirebaseAppBootstrapResult is provided at app boot.',
  );
});

final _projectApiFactoryProvider = Provider<RoomForgeProjectApiFactory>((ref) {
  return _defaultProjectApiFactory;
});

final _availableCamerasProvider = Provider<RoomForgeAvailableCameras>((ref) {
  return camera.availableCameras;
});

final _initialLocationProvider = Provider<String>((ref) => '/projects');

final _authSessionProvider = StreamProvider<AuthSession?>((ref) {
  return ref.watch(_bootstrapProvider).authRepository.authStateChanges();
});

class _PendingCaptureDraft {
  const _PendingCaptureDraft({
    required this.roleId,
    required this.filename,
    required this.contentType,
    required this.bytes,
    required this.widthPx,
    required this.heightPx,
    required this.createdAt,
  });

  final String roleId;
  final String filename;
  final String contentType;
  final Uint8List bytes;
  final int widthPx;
  final int heightPx;
  final DateTime createdAt;
}

Map<String, _PendingCaptureDraft> _pendingDraftsForProject(String projectId) {
  return _pendingCaptureDraftsByProject[projectId] ??
      const <String, _PendingCaptureDraft>{};
}

_PendingCaptureDraft? _pendingDraftForRole(String projectId, String roleId) {
  return _pendingCaptureDraftsByProject[projectId]?[roleId];
}

void _savePendingDraft(String projectId, _PendingCaptureDraft draft) {
  final drafts = _pendingCaptureDraftsByProject.putIfAbsent(
    projectId,
    () => <String, _PendingCaptureDraft>{},
  );
  drafts[draft.roleId] = draft;
}

void _removePendingDraft(String projectId, String roleId) {
  final drafts = _pendingCaptureDraftsByProject[projectId];
  if (drafts == null) return;
  drafts.remove(roleId);
  if (drafts.isEmpty) {
    _pendingCaptureDraftsByProject.remove(projectId);
  }
}

Set<String> _pendingRequiredRoleIds(String projectId) {
  return {
    for (final roleId in _pendingDraftsForProject(projectId).keys)
      if (_requiredGuidedCaptureRoleIds.contains(roleId)) roleId,
  };
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      systemNavigationBarColor: _paper,
      statusBarIconBrightness: Brightness.light,
      systemNavigationBarIconBrightness: Brightness.light,
    ),
  );

  final bootstrap = await FirebaseAppBootstrap.initialize();
  runApp(RoomForgeMobileApp(bootstrap: bootstrap));
}

ProjectApi _defaultProjectApiFactory(
  FirebaseAppBootstrapResult bootstrap,
  AuthSession session,
) {
  return RoomForgeBackendBindings.projectApi(
    backendMode: bootstrap.backendMode,
    authRepository: bootstrap.authRepository,
    session: session,
    floorPlanRepository: bootstrap.floorPlanRepository,
    geometryRepository: bootstrap.geometryRepository,
    layoutRepository: bootstrap.layoutRepository,
    projectRepository: bootstrap.projectRepository,
    reconstructionRepository: bootstrap.reconstructionRepository,
    roomDimensionsRepository: bootstrap.roomDimensionsRepository,
    sceneUnderstandingRepository: bootstrap.sceneUnderstandingRepository,
    sourceImageRepository: bootstrap.sourceImageRepository,
    sourceImageUploader: bootstrap.sourceImageUploader,
  );
}

class RoomForgeMobileApp extends StatelessWidget {
  const RoomForgeMobileApp({
    required this.bootstrap,
    this.projectApiFactory,
    this.availableCameras,
    this.initialLocation = '/projects',
    super.key,
  });

  final FirebaseAppBootstrapResult bootstrap;
  final RoomForgeProjectApiFactory? projectApiFactory;
  final RoomForgeAvailableCameras? availableCameras;
  final String initialLocation;

  @override
  Widget build(BuildContext context) {
    return ProviderScope(
      overrides: [
        _bootstrapProvider.overrideWithValue(bootstrap),
        _projectApiFactoryProvider.overrideWithValue(
          projectApiFactory ?? _defaultProjectApiFactory,
        ),
        _availableCamerasProvider.overrideWithValue(
          availableCameras ?? camera.availableCameras,
        ),
        _initialLocationProvider.overrideWithValue(initialLocation),
      ],
      child: const _RoomForgeRouterApp(),
    );
  }
}

class _RoomForgeRouterApp extends ConsumerWidget {
  const _RoomForgeRouterApp();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final bootstrap = ref.watch(_bootstrapProvider);
    final authState = ref.watch(_authSessionProvider);
    final session = authState.value;
    final projectApi = session == null
        ? null
        : ref.watch(_projectApiFactoryProvider)(bootstrap, session);
    final router = _mobileRouter(
      bootstrap: bootstrap,
      session: session,
      projectApi: projectApi,
      availableCameras: ref.watch(_availableCamerasProvider),
      initialLocation: ref.watch(_initialLocationProvider),
    );

    return MaterialApp.router(
      title: 'RoomForge',
      debugShowCheckedModeBanner: false,
      theme: _roomForgeTheme(),
      routerConfig: router,
    );
  }
}

ThemeData _roomForgeTheme() {
  return ThemeData(
    colorScheme: const ColorScheme.dark(
      primary: _primary,
      onPrimary: _paper,
      secondary: _success,
      surface: _panel,
      onSurface: _ink,
      error: _danger,
      onError: _paper,
    ),
    scaffoldBackgroundColor: _paper,
    useMaterial3: true,
    appBarTheme: const AppBarTheme(
      backgroundColor: Color(0xDD08090B),
      foregroundColor: _ink,
      elevation: 0,
      centerTitle: true,
      surfaceTintColor: Colors.transparent,
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size.fromHeight(50),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        textStyle: const TextStyle(fontWeight: FontWeight.w800),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: _ink,
        side: const BorderSide(color: _borderStrong),
        minimumSize: const Size.fromHeight(48),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        textStyle: const TextStyle(fontWeight: FontWeight.w800),
      ),
    ),
  );
}

GoRouter _mobileRouter({
  required FirebaseAppBootstrapResult bootstrap,
  required AuthSession? session,
  required ProjectApi? projectApi,
  required RoomForgeAvailableCameras availableCameras,
  required String initialLocation,
}) {
  return GoRouter(
    initialLocation: initialLocation,
    redirect: (context, state) {
      final path = state.uri.path;
      final signedIn = session != null;
      if (!signedIn && path != '/login') return '/login';
      if (signedIn && (path == '/' || path == '/login')) return '/projects';
      return null;
    },
    routes: [
      GoRoute(path: '/', builder: (context, state) => const _MobileSplash()),
      GoRoute(
        path: '/login',
        builder: (context, state) => _MobileSignInScreen(
          authRepository: bootstrap.authRepository,
          setupMessage: bootstrap.authSetupMessage,
        ),
      ),
      GoRoute(
        path: '/projects',
        builder: (context, state) => _ProjectsScreen(
          session: session!,
          projectApi: projectApi!,
          authRepository: bootstrap.authRepository,
        ),
      ),
      GoRoute(
        path: '/projects/:projectId',
        builder: (context, state) => _ProjectOverviewScreen(
          projectId: state.pathParameters['projectId']!,
          projectApi: projectApi!,
        ),
      ),
      GoRoute(
        path: '/projects/:projectId/capture',
        builder: (context, state) => _GuidedCaptureCameraScreen(
          projectId: state.pathParameters['projectId']!,
          projectApi: projectApi!,
          availableCameras: availableCameras,
          initialRoleId: state.uri.queryParameters['role'],
        ),
      ),
      GoRoute(
        path: '/projects/:projectId/upload',
        builder: (context, state) => _UploadProgressScreen(
          projectId: state.pathParameters['projectId']!,
          projectApi: projectApi!,
        ),
      ),
      GoRoute(
        path: '/projects/:projectId/reconstruction',
        builder: (context, state) => _ReconstructionStatusScreen(
          projectId: state.pathParameters['projectId']!,
          projectApi: projectApi!,
        ),
      ),
      GoRoute(
        path: '/projects/:projectId/preview',
        builder: (context, state) => _ModelPreviewScreen(
          projectId: state.pathParameters['projectId']!,
          projectApi: projectApi!,
        ),
      ),
    ],
    errorBuilder: (context, state) => _RouteErrorScreen(error: state.error),
  );
}

String _projectPath(String projectId) {
  return '/projects/${Uri.encodeComponent(projectId)}';
}

String _capturePath(String projectId, {String? roleId}) {
  final base = '${_projectPath(projectId)}/capture';
  final queryParameters = <String, String>{
    if (roleId != null && roleId.isNotEmpty) 'role': roleId,
  };
  if (queryParameters.isEmpty) return base;
  return Uri(path: base, queryParameters: queryParameters).toString();
}

String _reconstructionPath(String projectId) {
  return '${_projectPath(projectId)}/reconstruction';
}

String _previewPath(String projectId) {
  return '${_projectPath(projectId)}/preview';
}

void _pushMobileRoute(BuildContext context, String location) {
  unawaited(context.push(location));
}

void _popOrGo(BuildContext context, String fallbackLocation) {
  if (context.canPop()) {
    context.pop();
    return;
  }

  context.go(fallbackLocation);
}

class _BackFallbackScope extends StatelessWidget {
  const _BackFallbackScope({
    required this.fallbackLocation,
    required this.child,
  });

  final String fallbackLocation;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        _popOrGo(context, fallbackLocation);
      },
      child: child,
    );
  }
}

class _MobileSplash extends StatelessWidget {
  const _MobileSplash();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      body: _MobileBackdrop(
        child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
      ),
    );
  }
}

class _MobileSignInScreen extends StatefulWidget {
  const _MobileSignInScreen({
    required this.authRepository,
    required this.setupMessage,
  });

  final AuthRepository authRepository;
  final String? setupMessage;

  @override
  State<_MobileSignInScreen> createState() => _MobileSignInScreenState();
}

class _MobileSignInScreenState extends State<_MobileSignInScreen> {
  String? _error;
  bool _busy = false;

  Future<void> _signIn() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.authRepository.signInWithGoogle();
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = error.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: _MobileBackdrop(
        blur: true,
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(22, 22, 22, 22),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const _MobileBrand(),
                const Spacer(),
                const _Eyebrow('PHOTO TO METRIC ROOM'),
                const SizedBox(height: 12),
                Text(
                  'Photos to\n3D rooms.',
                  style: Theme.of(context).textTheme.displaySmall?.copyWith(
                    color: _ink,
                    fontWeight: FontWeight.w900,
                    height: 1.02,
                    letterSpacing: 0,
                  ),
                ),
                const SizedBox(height: 14),
                const Text(
                  'Scan your room with guided app capture to build a metric 3D space automatically.',
                  style: TextStyle(color: _muted, fontSize: 15, height: 1.45),
                ),
                const SizedBox(height: 26),
                _HandoffNote(
                  icon: Icons.phone_android_outlined,
                  text: 'Capture in this app, refine layouts on desktop',
                ),
                if (widget.setupMessage != null) ...[
                  const SizedBox(height: 12),
                  _NoticeCard(
                    tone: _warning,
                    title: 'Firebase setup required',
                    body: widget.setupMessage!,
                  ),
                ],
                if (_error != null) ...[
                  const SizedBox(height: 12),
                  _NoticeCard(tone: _danger, title: 'Sign-in failed', body: _error!),
                ],
                const SizedBox(height: 14),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    onPressed: _busy ? null : _signIn,
                    icon: _busy
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.login_outlined),
                    label: Text(_busy ? 'Preparing sign-in...' : 'Continue with Google'),
                  ),
                ),
                const SizedBox(height: 12),
                const Text(
                  'By continuing, you agree to the Terms of Use and Privacy Policy.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: _dim, fontSize: 12.5, height: 1.4),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _ProjectsScreen extends StatefulWidget {
  const _ProjectsScreen({
    required this.session,
    required this.projectApi,
    required this.authRepository,
  });

  final AuthSession session;
  final ProjectApi projectApi;
  final AuthRepository authRepository;

  @override
  State<_ProjectsScreen> createState() => _ProjectsScreenState();
}

class _ProjectsScreenState extends State<_ProjectsScreen> {
  late Future<List<RoomProject>> _projectsFuture;
  String? _status;
  bool _creating = false;
  DateTime? _lastBackPressedAt;

  @override
  void initState() {
    super.initState();
    _projectsFuture = _loadProjects();
  }

  Future<List<RoomProject>> _loadProjects() async {
    try {
      return await widget.projectApi.listProjects();
    } catch (error) {
      if (mounted) setState(() => _status = 'Failed to load projects: $error');
      return const [];
    }
  }

  Future<void> _refresh() async {
    setState(() => _projectsFuture = _loadProjects());
    await _projectsFuture;
  }

  Future<void> _createProject({bool openCapture = false}) async {
    setState(() {
      _creating = true;
      _status = 'Creating a new room project.';
    });
    try {
      final project = await widget.projectApi.createProject(
        name: 'Room capture ${DateTime.now().millisecondsSinceEpoch}',
        description: 'Started from mobile guided capture.',
      );
      if (!mounted) return;
      setState(() => _projectsFuture = _loadProjects());
      _pushMobileRoute(
        context,
        openCapture ? _capturePath(project.id) : _projectPath(project.id),
      );
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'Failed to create project: $error');
    } finally {
      if (mounted) setState(() => _creating = false);
    }
  }

  Future<void> _renameProject(RoomProject project) async {
    final updatedName = await _showProjectNameDialog(
      context,
      title: 'Rename project',
      initialName: project.name,
      actionLabel: 'Save',
    );
    if (updatedName == null || updatedName == project.name) return;

    setState(() => _status = 'Renaming project.');
    try {
      await widget.projectApi.updateProject(
        projectId: project.id,
        name: updatedName,
        description: project.description,
      );
      if (!mounted) return;
      setState(() {
        _status = 'Project renamed.';
        _projectsFuture = _loadProjects();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'Failed to rename project: $error');
    }
  }

  Future<void> _deleteProject(RoomProject project) async {
    final confirmed = await _confirmProjectDelete(context, project);
    if (confirmed != true) return;

    setState(() => _status = 'Deleting project.');
    try {
      await widget.projectApi.deleteProject(project.id);
      if (!mounted) return;
      setState(() {
        _status = 'Project deleted.';
        _projectsFuture = _loadProjects();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'Failed to delete project: $error');
    }
  }

  void _showProjectActions(RoomProject project) {
    _showProjectActionsSheet(
      context,
      project: project,
      onRename: () => unawaited(_renameProject(project)),
      onDelete: () => unawaited(_deleteProject(project)),
    );
  }

  Future<void> _openCaptureFor(List<RoomProject> projects) async {
    if (projects.isEmpty) {
      await _createProject(openCapture: true);
      return;
    }
    _pushMobileRoute(context, _capturePath(projects.first.id));
  }

  void _handleRootBack() {
    final now = DateTime.now();
    final previous = _lastBackPressedAt;
    _lastBackPressedAt = now;
    if (previous != null &&
        now.difference(previous) < const Duration(seconds: 2)) {
      SystemNavigator.pop();
      return;
    }

    ScaffoldMessenger.of(
      context,
    ).showSnackBar(const SnackBar(content: Text('Press back again to exit the app.')));
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        _handleRootBack();
      },
      child: Scaffold(
        appBar: _MobileTopBar(
          title: const _MobileBrand(),
          leading: const SizedBox.shrink(),
          actions: [
            IconButton(
              tooltip: 'Search',
              onPressed: () =>
                  setState(() => _status = 'Search will be connected in a follow-up mobile step.'),
              icon: const Icon(Icons.search_outlined),
            ),
            _Avatar(session: widget.session),
            IconButton(
              tooltip: 'Sign out',
              onPressed: widget.authRepository.signOut,
              icon: const Icon(Icons.logout_outlined),
            ),
          ],
        ),
        body: _MobileBackdrop(
          opacity: 0.07,
          child: SafeArea(
            top: false,
            child: FutureBuilder<List<RoomProject>>(
              future: _projectsFuture,
              builder: (context, snapshot) {
                final projects = snapshot.data ?? const <RoomProject>[];
                return RefreshIndicator(
                  onRefresh: _refresh,
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(18, 18, 18, 96),
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.end,
                        children: [
                          Expanded(
                            child: Text(
                              'My projects',
                              style: Theme.of(context).textTheme.headlineSmall
                                  ?.copyWith(
                                    color: _ink,
                                    fontWeight: FontWeight.w900,
                                    letterSpacing: 0,
                                  ),
                            ),
                          ),
                          Text(
                            '${projects.length}',
                            style: const TextStyle(
                              color: _dim,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 14),
                      const _ProjectFilterChips(),
                      if (_status != null) ...[
                        const SizedBox(height: 14),
                        _NoticeCard(
                          tone: _primary,
                          title: 'Status',
                          body: _status!,
                        ),
                      ],
                      const SizedBox(height: 16),
                      if (snapshot.connectionState == ConnectionState.waiting)
                        const _LoadingPanel(label: 'Loading projects')
                      else if (projects.isEmpty)
                        _EmptyProjectCard(
                          onCreateProject: () => _createProject(),
                        )
                      else
                        ...projects.map(
                          (project) => _ProjectPreviewCard(
                            project: project,
                            onMenu: () => _showProjectActions(project),
                            onOpen: () => _pushMobileRoute(
                              context,
                              _projectPath(project.id),
                            ),
                          ),
                        ),
                    ],
                  ),
                );
              },
            ),
          ),
        ),
        floatingActionButtonLocation: FloatingActionButtonLocation.centerFloat,
        floatingActionButton: FutureBuilder<List<RoomProject>>(
          future: _projectsFuture,
          builder: (context, snapshot) {
            return FloatingActionButton.extended(
              onPressed: _creating
                  ? null
                  : () => unawaited(_openCaptureFor(snapshot.data ?? const [])),
              backgroundColor: _primary,
              foregroundColor: _paper,
              icon: _creating
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.photo_camera_outlined),
              label: Text(_creating ? 'Creating...' : 'New room capture'),
            );
          },
        ),
      ),
    );
  }
}

class _ProjectOverviewScreen extends StatefulWidget {
  const _ProjectOverviewScreen({
    required this.projectId,
    required this.projectApi,
  });

  final String projectId;
  final ProjectApi projectApi;

  @override
  State<_ProjectOverviewScreen> createState() => _ProjectOverviewScreenState();
}

class _ProjectOverviewScreenState extends State<_ProjectOverviewScreen> {
  final ImagePicker _imagePicker = ImagePicker();
  late Future<_ProjectDetails> _detailsFuture;
  String? _status;
  bool _statusIsError = false;
  final Set<String> _uploadingDraftRoleIds = <String>{};
  final Map<String, String> _uploadErrorsByRole = <String, String>{};
  Future<_ProjectDetails>? _uploadReadyDetailsFuture;

  @override
  void initState() {
    super.initState();
    _detailsFuture = _loadDetails();
  }

  Future<_ProjectDetails> _loadDetails() async {
    final project = await widget.projectApi.getProject(widget.projectId);
    RoomDimensions? dimensions;
    CaptureSessionSnapshot? captureSnapshot;
    try {
      dimensions = await widget.projectApi.getRoomDimensions(
        projectId: widget.projectId,
      );
    } catch (_) {
      dimensions = null;
    }
    try {
      captureSnapshot = await widget.projectApi.loadLatestCaptureSession(
        projectId: widget.projectId,
      );
    } catch (_) {
      captureSnapshot = null;
    }
    return _ProjectDetails(
      project: project,
      dimensions: dimensions,
      captureSnapshot: captureSnapshot,
    );
  }

  Future<void> _saveSampleDimensions() async {
    setState(() => _status = 'Saving sample dimensions.');
    try {
      await widget.projectApi.saveRoomDimensions(
        projectId: widget.projectId,
        widthValue: 5.2,
        depthValue: 6.0,
        heightValue: 2.8,
      );
      if (!mounted) return;
      setState(() {
        _status = 'Saved 5.2 x 6.0 x 2.8 m dimensions.';
        _detailsFuture = _loadDetails();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'Failed to save dimensions: $error');
    }
  }

  Future<void> _openCaptureRole(String? roleId) async {
    await context.push(_capturePath(widget.projectId, roleId: roleId));
    if (!mounted) return;
    setState(() => _detailsFuture = _loadDetails());
  }

  Future<void> _renameProject(RoomProject project) async {
    final updatedName = await _showProjectNameDialog(
      context,
      title: 'Rename project',
      initialName: project.name,
      actionLabel: 'Save',
    );
    if (updatedName == null || updatedName == project.name) return;

    setState(() => _status = 'Renaming project.');
    try {
      await widget.projectApi.updateProject(
        projectId: project.id,
        name: updatedName,
        description: project.description,
      );
      if (!mounted) return;
      setState(() {
        _status = 'Project renamed.';
        _detailsFuture = _loadDetails();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'Failed to rename project: $error');
    }
  }

  Future<void> _deleteProject(RoomProject project) async {
    final confirmed = await _confirmProjectDelete(context, project);
    if (confirmed != true) return;

    setState(() => _status = 'Deleting project.');
    try {
      await widget.projectApi.deleteProject(project.id);
      if (!mounted) return;
      context.go('/projects');
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'Failed to delete project: $error');
    }
  }

  void _showProjectActions(RoomProject project) {
    _showProjectActionsSheet(
      context,
      project: project,
      onRename: () => unawaited(_renameProject(project)),
      onDelete: () => unawaited(_deleteProject(project)),
      onDesktopLink: () =>
          unawaited(_copyProjectLink(context, _desktopEditorLink(project.id))),
    );
  }

  Future<void> _selectRoleImageFromDevice(String roleId) async {
    if (_uploadingDraftRoleIds.contains(roleId)) return;

    final role = _guidedCaptureRoleById(roleId);
    if (role == null) return;

    final roleLabel = _roleShortLabel(role.id);
    setState(() {
      _status = 'Selecting $roleLabel image.';
      _statusIsError = false;
      _uploadErrorsByRole.remove(role.id);
    });

    try {
      final image = await _imagePicker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 1920,
        maxHeight: 1920,
        imageQuality: 82,
        requestFullMetadata: false,
      );
      if (image == null) {
        if (!mounted) return;
        setState(() {
          _status = '$roleLabel image selection cancelled.';
          _statusIsError = false;
        });
        return;
      }

      _savePendingDraft(
        widget.projectId,
        await _pendingDraftFromImage(roleId: role.id, image: image),
      );

      if (!mounted) return;
      setState(() {
        _status = '$roleLabel image selected. Ready to upload.';
        _statusIsError = false;
        _uploadErrorsByRole.remove(role.id);
        _detailsFuture = _loadDetails();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _status = '$roleLabel image selection failed: $error';
        _statusIsError = true;
      });
    }
  }

  Future<_ProjectDetails> _ensureCaptureSession(_ProjectDetails details) async {
    var dimensions = details.dimensions;
    var snapshot = details.captureSnapshot;

    if (dimensions == null) {
      setState(() {
        _status = 'Saving room dimensions first.';
        _statusIsError = false;
      });
      dimensions = await widget.projectApi.saveRoomDimensions(
        projectId: widget.projectId,
        widthValue: 5.2,
        depthValue: 6.0,
        heightValue: 2.8,
      );
    }

    if (snapshot == null) {
      setState(() {
        _status = 'Starting guided capture session.';
        _statusIsError = false;
      });
      final session = await widget.projectApi.createCaptureSession(
        projectId: widget.projectId,
        depthEnabled: false,
      );
      snapshot = CaptureSessionSnapshot(
        session: session,
        images: const <CaptureImage>[],
      );
    }

    return _ProjectDetails(
      project: details.project,
      dimensions: dimensions,
      captureSnapshot: snapshot,
    );
  }

  Future<_ProjectDetails> _ensureUploadReadyDetails() {
    final pending = _uploadReadyDetailsFuture;
    if (pending != null) return pending;

    late final Future<_ProjectDetails> readyDetails;
    readyDetails = _loadDetails().then(_ensureCaptureSession).whenComplete(() {
      if (_uploadReadyDetailsFuture == readyDetails) {
        _uploadReadyDetailsFuture = null;
      }
    });
    _uploadReadyDetailsFuture = readyDetails;
    return readyDetails;
  }

  CaptureSession _captureSessionFromDetails(_ProjectDetails details) {
    final session = details.captureSnapshot?.session;
    if (session == null) {
      throw const ProjectApiException(
        'Could not create a guided capture session.',
        code: 'capture_session_unavailable',
      );
    }
    return session;
  }

  Future<void> _uploadPendingDraft(
    CaptureSession session,
    _PendingCaptureDraft draft,
  ) async {
    final roleLabel = _roleShortLabel(draft.roleId);
    await widget.projectApi.uploadCaptureImage(
      projectId: widget.projectId,
      captureSessionId: session.id,
      role: draft.roleId,
      filename: _captureFilename(draft.roleId, draft.filename),
      contentType: draft.contentType,
      bytes: draft.bytes,
      widthPx: draft.widthPx,
      heightPx: draft.heightPx,
      captureOrder: _captureOrderForRole(draft.roleId),
      onProgress: (progress) {
        if (!mounted) return;
        final activeUploads = _uploadingDraftRoleIds.length;
        setState(() {
          _status = activeUploads > 1
              ? 'Uploading $activeUploads images · '
                    '$roleLabel ${(progress * 100).round()}%'
              : 'Uploading $roleLabel ${(progress * 100).round()}%';
        });
      },
    );
    _removePendingDraft(widget.projectId, draft.roleId);
  }

  Future<void> _uploadPendingRole(String roleId) async {
    final draft = _pendingDraftForRole(widget.projectId, roleId);
    if (draft == null || _uploadingDraftRoleIds.contains(roleId)) return;

    final roleLabel = _roleShortLabel(roleId);
    setState(() {
      _uploadingDraftRoleIds.add(roleId);
      _uploadErrorsByRole.remove(roleId);
      _status = 'Preparing $roleLabel upload.';
      _statusIsError = false;
    });

    try {
      final ready = await _ensureUploadReadyDetails();
      await _uploadPendingDraft(_captureSessionFromDetails(ready), draft);

      if (!mounted) return;
      setState(() {
        _status = '$roleLabel upload complete.';
        _statusIsError = false;
        _uploadErrorsByRole.remove(roleId);
        _detailsFuture = _loadDetails();
      });
    } catch (error) {
      if (!mounted) return;
      final message = _friendlyUploadError(error);
      setState(() {
        _uploadErrorsByRole[roleId] = message;
        _status = '$roleLabel upload failed: $message';
        _statusIsError = true;
      });
    } finally {
      if (mounted) {
        setState(() => _uploadingDraftRoleIds.remove(roleId));
      }
    }
  }

  Future<void> _uploadAllPendingRoles() async {
    final pendingDrafts = Map<String, _PendingCaptureDraft>.from(
      _pendingDraftsForProject(widget.projectId),
    );
    final draftsToUpload = pendingDrafts.values
        .where((draft) => !_uploadingDraftRoleIds.contains(draft.roleId))
        .toList(growable: false);
    if (draftsToUpload.isEmpty) return;

    setState(() {
      for (final draft in draftsToUpload) {
        _uploadingDraftRoleIds.add(draft.roleId);
        _uploadErrorsByRole.remove(draft.roleId);
      }
      _status = 'Preparing ${draftsToUpload.length} images for upload.';
      _statusIsError = false;
    });

    final failures = <String, String>{};
    try {
      final ready = await _ensureUploadReadyDetails();
      final session = _captureSessionFromDetails(ready);
      await Future.wait(
        draftsToUpload.map((draft) async {
          try {
            await _uploadPendingDraft(session, draft);
          } catch (error) {
            failures[draft.roleId] = _friendlyUploadError(error);
          } finally {
            if (mounted) {
              setState(() => _uploadingDraftRoleIds.remove(draft.roleId));
            }
          }
        }),
      );

      if (!mounted) return;
      final uploadedCount = draftsToUpload.length - failures.length;
      setState(() {
        for (final entry in failures.entries) {
          _uploadErrorsByRole[entry.key] = entry.value;
        }
        if (failures.isEmpty) {
          _status = 'Uploaded ${draftsToUpload.length} images.';
          _statusIsError = false;
        } else {
          final failedLabels = failures.keys.map(_roleShortLabel).join(', ');
          final firstError = failures.values.first;
          _status =
              '$uploadedCount uploaded · ${failures.length} failed ($failedLabels): $firstError';
          _statusIsError = true;
        }
        _detailsFuture = _loadDetails();
      });
    } catch (error) {
      if (!mounted) return;
      final message = _friendlyUploadError(error);
      setState(() {
        for (final draft in draftsToUpload) {
          _uploadingDraftRoleIds.remove(draft.roleId);
          _uploadErrorsByRole[draft.roleId] = message;
        }
        _status = 'Batch upload failed: $message';
        _statusIsError = true;
      });
    }
  }

  void _discardPendingRole(String roleId) {
    if (_uploadingDraftRoleIds.contains(roleId)) return;
    _removePendingDraft(widget.projectId, roleId);
    setState(() {
      _uploadErrorsByRole.remove(roleId);
      _status = 'Discarded ${_roleShortLabel(roleId)} capture.';
      _statusIsError = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    return _BackFallbackScope(
      fallbackLocation: '/projects',
      child: FutureBuilder<_ProjectDetails>(
        future: _detailsFuture,
        builder: (context, snapshot) {
          final details = snapshot.data;
          final title = details?.project.name ?? 'Project';
          final workflow = details == null
              ? null
              : _MobileWorkflowState.fromDetails(details);
          return Scaffold(
            appBar: _MobileTopBar(
              title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
              workflow: workflow,
              leading: _RoundIconButton(
                tooltip: 'Back',
                icon: Icons.chevron_left,
                onPressed: () => _popOrGo(context, '/projects'),
              ),
              actions: [
                IconButton(
                  tooltip: 'More',
                  onPressed: details == null
                      ? null
                      : () => _showProjectActions(details.project),
                  icon: const Icon(Icons.more_horiz),
                ),
              ],
            ),
            body: _MobileBackdrop(
              opacity: 0.07,
              child: SafeArea(
                top: false,
                child: _AsyncDetailsView(
                  snapshot: snapshot,
                  builder: (context, loaded) => ListView(
                    padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
                    children: [
                      if (_status != null) ...[
                        _NoticeCard(
                          tone: _statusIsError ? _danger : _primary,
                          title: _statusIsError ? 'Upload error' : 'Status',
                          body: _status!,
                        ),
                        const SizedBox(height: 16),
                      ],
                      _SourceImagesCard(
                        details: loaded,
                        pendingDrafts: _pendingDraftsForProject(
                          widget.projectId,
                        ),
                        uploadingRoleIds: _uploadingDraftRoleIds,
                        uploadErrorsByRole: _uploadErrorsByRole,
                        statusMessage: _status,
                        statusIsError: _statusIsError,
                        onSelectRoleImage: (roleId) =>
                            unawaited(_selectRoleImageFromDevice(roleId)),
                        onCaptureRole: (roleId) =>
                            unawaited(_openCaptureRole(roleId)),
                        onUploadRole: (roleId) =>
                            unawaited(_uploadPendingRole(roleId)),
                        onUploadAll: () => unawaited(_uploadAllPendingRoles()),
                        onDiscardDraft: _discardPendingRole,
                      ),
                      const SizedBox(height: 16),
                      if (loaded.dimensions == null)
                        _NoticeCard(
                          tone: _warning,
                          title: 'Room dimensions required',
                          body: 'Metric room dimensions are required before starting guided capture.',
                          action: OutlinedButton.icon(
                            onPressed: _saveSampleDimensions,
                            icon: const Icon(Icons.straighten_outlined),
                            label: const Text('Use sample dimensions'),
                          ),
                        )
                      else
                        _DesktopHandoffCard(projectId: loaded.project.id),
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _GuidedCaptureCameraScreen extends StatefulWidget {
  const _GuidedCaptureCameraScreen({
    required this.projectId,
    required this.projectApi,
    required this.availableCameras,
    this.initialRoleId,
  });

  final String projectId;
  final ProjectApi projectApi;
  final RoomForgeAvailableCameras availableCameras;
  final String? initialRoleId;

  @override
  State<_GuidedCaptureCameraScreen> createState() =>
      _GuidedCaptureCameraScreenState();
}

class _GuidedCaptureCameraScreenState
    extends State<_GuidedCaptureCameraScreen> {
  final ImagePicker _imagePicker = ImagePicker();
  late Future<_ProjectDetails> _detailsFuture;
  Future<void>? _cameraInitialization;
  camera.CameraController? _cameraController;
  String? _cameraStatus;
  String? _status;
  String? _selectedRoleId;
  bool _busy = false;
  WalkthroughCaptureMode _captureMode = WalkthroughCaptureMode.photoAngles;
  bool _isRecordingVideo = false;
  bool _uploadingVideo = false;
  int _videoElapsedSeconds = 0;
  Timer? _videoTimer;
  XFile? _lastRecordedVideo;

  @override
  void initState() {
    super.initState();
    unawaited(_enterCaptureOrientation());
    _selectedRoleId = _normalizedCaptureRoleId(widget.initialRoleId);
    _cameraStatus = 'Preparing camera.';
    _detailsFuture = _loadDetails();
    _cameraInitialization = _initializeCamera();
  }

  @override
  void didUpdateWidget(covariant _GuidedCaptureCameraScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.initialRoleId != oldWidget.initialRoleId) {
      _selectedRoleId = _normalizedCaptureRoleId(widget.initialRoleId);
    }
  }

  @override
  void dispose() {
    _videoTimer?.cancel();
    unawaited(_cameraController?.dispose());
    unawaited(_restoreMobileOrientation());
    super.dispose();
  }

  Future<void> _enterCaptureOrientation() async {
    await SystemChrome.setPreferredOrientations(_captureScreenOrientations);
    await SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
  }

  Future<void> _restoreMobileOrientation() async {
    await SystemChrome.setPreferredOrientations(
      _systemManagedScreenOrientations,
    );
    await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  }

  Future<void> _initializeCamera() async {
    try {
      final cameras = await widget.availableCameras().timeout(
        const Duration(seconds: 6),
      );
      if (cameras.isEmpty) {
        if (!mounted) return;
        setState(() => _cameraStatus = 'No camera available.');
        return;
      }

      final selectedCamera = cameras.firstWhere(
        (description) =>
            description.lensDirection == camera.CameraLensDirection.back,
        orElse: () => cameras.first,
      );
      var controller = camera.CameraController(
        selectedCamera,
        _captureResolutionPreset,
        enableAudio: false,
      );
      try {
        await controller.initialize();
      } on camera.CameraException {
        await controller.dispose();
        controller = camera.CameraController(
          selectedCamera,
          _captureFallbackResolutionPreset,
          enableAudio: false,
        );
        await controller.initialize();
      }
      await controller.lockCaptureOrientation(_captureScreenOrientation);
      if (!mounted) {
        await controller.dispose();
        return;
      }
      setState(() {
        _cameraController = controller;
        _cameraStatus = null;
      });
    } on camera.CameraException catch (error) {
      if (!mounted) return;
      setState(() => _cameraStatus = _cameraErrorMessage(error));
    } catch (error) {
      if (!mounted) return;
      setState(() => _cameraStatus = 'Could not start camera: $error');
    }
  }

  Future<_ProjectDetails> _loadDetails() async {
    final project = await widget.projectApi.getProject(widget.projectId);
    RoomDimensions? dimensions;
    CaptureSessionSnapshot? captureSnapshot;
    try {
      dimensions = await widget.projectApi.getRoomDimensions(
        projectId: widget.projectId,
      );
    } catch (_) {
      dimensions = null;
    }
    try {
      captureSnapshot = await widget.projectApi.loadLatestCaptureSession(
        projectId: widget.projectId,
      );
    } catch (_) {
      captureSnapshot = null;
    }
    return _ProjectDetails(
      project: project,
      dimensions: dimensions,
      captureSnapshot: captureSnapshot,
    );
  }

  GuidedCaptureRoleInstruction? _activeRole(CaptureSessionSnapshot? snapshot) {
    final selected = _guidedCaptureRoleById(_selectedRoleId);
    if (selected != null) return selected;
    return _nextRequiredRoleByIds({
      ..._uploadedRoleIds(snapshot),
      ..._pendingRequiredRoleIds(widget.projectId),
    });
  }

  Future<void> _selectAndStageRoleImage(
    _ProjectDetails details,
    Future<XFile?> Function() selectImage, {
    required String sourceLabel,
    required String stagedLabel,
  }) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _status = null;
    });

    try {
      final role = _activeRole(details.captureSnapshot);
      if (role == null) {
        setState(() => _status = 'All required angles are captured.');
        return;
      }

      final roleLabel = _roleShortLabel(role.id);
      setState(() => _status = '${sourceLabel == 'select' ? 'Selecting' : 'Capturing'} $roleLabel angle photo.');
      final photo = await selectImage();
      if (photo == null) {
        if (!mounted) return;
        setState(() => _status = 'Photo $sourceLabel cancelled.');
        return;
      }

      _savePendingDraft(
        widget.projectId,
        await _pendingDraftFromImage(roleId: role.id, image: photo),
      );

      if (!mounted) return;
      final capturedOrUploaded = {
        ..._uploadedRequiredRoleIds(details.captureSnapshot),
        ..._pendingRequiredRoleIds(widget.projectId),
      };
      final nextRequired = _nextRequiredRoleByIds(capturedOrUploaded);
      setState(() {
        _status = '$roleLabel angle photo $stagedLabel. Review or upload from the source screen.';
        _selectedRoleId = nextRequired?.id ?? role.id;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'Failed to save capture: $error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _pickGalleryImage(_ProjectDetails details) {
    return _selectAndStageRoleImage(
      details,
      () => _imagePicker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 1920,
        maxHeight: 1920,
        imageQuality: 82,
        requestFullMetadata: false,
      ),
      sourceLabel: 'select',
      stagedLabel: 'selected',
    );
  }

  Future<void> _captureCameraImage(_ProjectDetails details) async {
    var controller = _cameraController;
    if (controller == null || !controller.value.isInitialized) {
      setState(() => _status = _cameraStatus ?? 'Preparing camera.');
      await _cameraInitialization;
      controller = _cameraController;
    }

    if (controller == null || !controller.value.isInitialized) {
      if (!mounted) return;
      setState(() => _status = _cameraStatus ?? 'Camera preview is unavailable.');
      return;
    }

    final activeController = controller;
    if (activeController.value.isTakingPicture) return;
    await _selectAndStageRoleImage(
      details,
      () async {
        await activeController.lockCaptureOrientation(_captureScreenOrientation);
        return activeController.takePicture();
      },
      sourceLabel: 'capture',
      stagedLabel: 'captured',
    );
  }

  Future<void> _toggleWalkthroughVideoRecording() async {
    final controller = _cameraController;
    if (controller == null || !controller.value.isInitialized) {
      setState(() => _status = _cameraStatus ?? 'Camera preview is unavailable.');
      return;
    }

    if (_isRecordingVideo) {
      _videoTimer?.cancel();
      try {
        final recorded = await controller.stopVideoRecording();
        if (!mounted) return;
        setState(() {
          _isRecordingVideo = false;
          _lastRecordedVideo = recorded;
          _status = '3D walkthrough recorded (${_videoElapsedSeconds}s). Tap Send to GPU or export.';
        });
      } catch (error) {
        if (!mounted) return;
        setState(() {
          _isRecordingVideo = false;
          _status = 'Could not stop video recording: $error';
        });
      }
      return;
    }

    try {
      await controller.lockCaptureOrientation(_captureScreenOrientation);
      await controller.startVideoRecording();
      if (!mounted) return;
      _videoTimer?.cancel();
      setState(() {
        _isRecordingVideo = true;
        _videoElapsedSeconds = 0;
        _lastRecordedVideo = null;
        _status = 'Recording 1080p 3D walkthrough — walk slowly with 75% overlap';
      });
      _videoTimer = Timer.periodic(const Duration(seconds: 1), (_) {
        if (!mounted) return;
        setState(() => _videoElapsedSeconds += 1);
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'Could not start video recording: $error');
    }
  }

  Future<void> _uploadRecordedWalkthrough(_ProjectDetails details) async {
    final clip = _lastRecordedVideo;
    if (clip == null) return;
    setState(() => _uploadingVideo = true);
    try {
      final bytes = await clip.readAsBytes();
      const workerUrl = String.fromEnvironment(
        'ROOMFORGE_GPU_WORKER_URL',
        defaultValue: 'http://127.0.0.1:8000',
      );
      final client = WalkthroughVideoUploadClient(workerBaseUrl: workerUrl);
      final dims = details.dimensions;
      final res = await client.uploadWalkthroughVideo(
        projectId: details.project.id,
        videoBytes: bytes,
        filename: clip.name.isNotEmpty ? clip.name : 'walkthrough.mp4',
        roomLengthM: dims?.depthValue ?? 4.2,
        roomWidthM: dims?.widthValue ?? 3.6,
        ceilingHeightM: dims?.heightValue ?? 2.7,
      );
      if (!mounted) return;
      setState(() => _status = 'Uploaded to GPU worker (job ${res.jobId})');
    } catch (error) {
      if (!mounted) return;
      setState(() => _status = 'GPU worker unreachable — video saved locally at ${clip.path}: $error');
    } finally {
      if (mounted) {
        setState(() => _uploadingVideo = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return _BackFallbackScope(
      fallbackLocation: _projectPath(widget.projectId),
      child: FutureBuilder<_ProjectDetails>(
        future: _detailsFuture,
        builder: (context, snapshot) {
          final details = snapshot.data;
          final uploadedRequired = _uploadedRequiredRoleIds(
            details?.captureSnapshot,
          );
          final capturedOrUploadedRequired = {
            ...uploadedRequired,
            ..._pendingRequiredRoleIds(widget.projectId),
          };
          final activeRole = _activeRole(details?.captureSnapshot);
          final progress =
              capturedOrUploadedRequired.length /
              _requiredGuidedCaptureRoles.length;
          final projectName = details?.project.name ?? 'Guided capture';
          final captureInstruction =
              _status ??
              (activeRole == null
                  ? 'Required captures complete · Upload photos from the source screen'
                  : 'Fit the room in a 16:9 landscape frame and capture the ${_roleShortLabel(activeRole.id)} angle');
          final captureBusy =
              _busy || snapshot.connectionState == ConnectionState.waiting;

          return Scaffold(
            backgroundColor: const Color(0xFF151719),
            body: _NativeCaptureLayout(
              leftRail: _CaptureLeftRail(
                hasUpload: capturedOrUploadedRequired.isNotEmpty,
                currentRoleId: activeRole?.id,
                captureMode: _captureMode,
                onToggleMode: _isRecordingVideo
                    ? null
                    : () => setState(() {
                          _captureMode =
                              _captureMode == WalkthroughCaptureMode.photoAngles
                                  ? WalkthroughCaptureMode.videoWalkthrough
                                  : WalkthroughCaptureMode.photoAngles;
                        }),
                onClose: () =>
                    _popOrGo(context, _projectPath(widget.projectId)),
                onExample: activeRole == null
                    ? null
                    : () {
                        final demo = captureAngleDemoForRole(activeRole.id);
                        if (demo == null) return;
                        unawaited(
                          showCaptureAngleDemoDialog(context, demo: demo),
                        );
                      },
                onGallery: details == null
                    ? null
                    : () => unawaited(_pickGalleryImage(details)),
              ),
              preview: _CapturePreviewPane(
                controller: _cameraController,
                initialization: _cameraInitialization,
                cameraStatus: _cameraStatus,
                projectName: projectName,
                instruction: captureInstruction,
                busy: _busy,
                walkthroughOverlay: _captureMode ==
                        WalkthroughCaptureMode.videoWalkthrough
                    ? WalkthroughCoverageRing(
                        tracker: WalkthroughCoverageTracker(
                          elapsedSeconds: _videoElapsedSeconds,
                        ),
                        isRecording: _isRecordingVideo,
                        hasRecordedClip: _lastRecordedVideo != null,
                        isUploading: _uploadingVideo,
                        onToggleRecord: () =>
                            unawaited(_toggleWalkthroughVideoRecording()),
                        onUploadLastRecording: details == null
                            ? null
                            : () => unawaited(_uploadRecordedWalkthrough(details)),
                      )
                    : null,
                onRetry: () {
                  final previousController = _cameraController;
                  unawaited(previousController?.dispose());
                  setState(() {
                    _cameraController = null;
                    _cameraStatus = 'Preparing camera.';
                    _cameraInitialization = _initializeCamera();
                  });
                },
              ),
              rightRail: _CaptureRightRail(
                progress: progress,
                busy: captureBusy,
                uploadedRoleIds: capturedOrUploadedRequired,
                currentRoleId: activeRole?.id,
                onShutter: details == null
                    ? null
                    : () => unawaited(_captureCameraImage(details)),
                onDone: () => context.go(_projectPath(widget.projectId)),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _UploadProgressScreen extends StatefulWidget {
  const _UploadProgressScreen({
    required this.projectId,
    required this.projectApi,
  });

  final String projectId;
  final ProjectApi projectApi;

  @override
  State<_UploadProgressScreen> createState() => _UploadProgressScreenState();
}

class _UploadProgressScreenState extends State<_UploadProgressScreen> {
  late Future<_ProjectDetails> _detailsFuture;

  @override
  void initState() {
    super.initState();
    _detailsFuture = _loadDetails();
  }

  Future<_ProjectDetails> _loadDetails() async {
    final project = await widget.projectApi.getProject(widget.projectId);
    RoomDimensions? dimensions;
    CaptureSessionSnapshot? captureSnapshot;
    try {
      dimensions = await widget.projectApi.getRoomDimensions(
        projectId: widget.projectId,
      );
      captureSnapshot = await widget.projectApi.loadLatestCaptureSession(
        projectId: widget.projectId,
      );
    } catch (_) {
      captureSnapshot = null;
    }
    return _ProjectDetails(
      project: project,
      dimensions: dimensions,
      captureSnapshot: captureSnapshot,
    );
  }

  @override
  Widget build(BuildContext context) {
    return _BackFallbackScope(
      fallbackLocation: _projectPath(widget.projectId),
      child: FutureBuilder<_ProjectDetails>(
        future: _detailsFuture,
        builder: (context, snapshot) {
          final workflow = snapshot.data == null
              ? null
              : _MobileWorkflowState.fromDetails(snapshot.data!);
          return Scaffold(
            appBar: _MobileTopBar(
              title: const Text('Upload'),
              workflow: workflow,
              leading: _RoundIconButton(
                tooltip: 'Close',
                icon: Icons.close,
                onPressed: () =>
                    _popOrGo(context, _projectPath(widget.projectId)),
              ),
              actions: const [SizedBox(width: 42)],
            ),
            body: _MobileBackdrop(
              opacity: 0.06,
              child: SafeArea(
                top: false,
                child: _AsyncDetailsView(
                  snapshot: snapshot,
                  builder: (context, details) {
                    final uploaded = _uploadedRequiredRoleIds(
                      details.captureSnapshot,
                    );
                    final total = _requiredGuidedCaptureRoles.length;
                    final value = total == 0 ? 0.0 : uploaded.length / total;
                    final complete = uploaded.length >= total;
                    return ListView(
                      padding: const EdgeInsets.fromLTRB(18, 24, 18, 32),
                      children: [
                        _UploadStatusBoard(
                          uploadedRoleIds: uploaded,
                          value: value.clamp(0.0, 1.0),
                          completed: uploaded.length,
                          total: total,
                        ),
                        const SizedBox(height: 20),
                        _HandoffNote(
                          icon: Icons.sync_outlined,
                          text: complete
                              ? 'All required sources are ready. Check the reconstruction status in the next step.'
                              : 'Capturing the remaining angles improves reconstruction input quality.',
                        ),
                      ],
                    );
                  },
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _ReconstructionStatusScreen extends StatefulWidget {
  const _ReconstructionStatusScreen({
    required this.projectId,
    required this.projectApi,
  });

  final String projectId;
  final ProjectApi projectApi;

  @override
  State<_ReconstructionStatusScreen> createState() =>
      _ReconstructionStatusScreenState();
}

class _ReconstructionStatusScreenState
    extends State<_ReconstructionStatusScreen> {
  late Future<_ProjectDetails> _detailsFuture;

  @override
  void initState() {
    super.initState();
    _detailsFuture = _loadDetails();
  }

  Future<_ProjectDetails> _loadDetails() async {
    final project = await widget.projectApi.getProject(widget.projectId);
    RoomDimensions? dimensions;
    CaptureSessionSnapshot? captureSnapshot;
    try {
      dimensions = await widget.projectApi.getRoomDimensions(
        projectId: widget.projectId,
      );
    } catch (_) {
      dimensions = null;
    }
    try {
      captureSnapshot = await widget.projectApi.loadLatestCaptureSession(
        projectId: widget.projectId,
      );
    } catch (_) {
      captureSnapshot = null;
    }
    return _ProjectDetails(
      project: project,
      dimensions: dimensions,
      captureSnapshot: captureSnapshot,
    );
  }

  Future<void> _refresh() async {
    final nextDetailsFuture = _loadDetails();
    setState(() {
      _detailsFuture = nextDetailsFuture;
    });

    try {
      final details = await nextDetailsFuture;
      if (!mounted) return;
      final workflow = _MobileWorkflowState.fromDetails(details);
      if (workflow.editReady) {
        context.go(_previewPath(widget.projectId));
      }
    } catch (_) {
      // FutureBuilder renders the load error; the refresh action should not
      // throw from the button handler.
    }
  }

  @override
  Widget build(BuildContext context) {
    return _BackFallbackScope(
      fallbackLocation: _projectPath(widget.projectId),
      child: FutureBuilder<_ProjectDetails>(
        future: _detailsFuture,
        builder: (context, snapshot) {
          final workflow = snapshot.data == null
              ? null
              : _MobileWorkflowState.fromDetails(snapshot.data!);
          return Scaffold(
            appBar: _MobileTopBar(
              title: const Text('Reconstruction'),
              workflow: workflow,
              leading: _RoundIconButton(
                tooltip: 'Back',
                icon: Icons.chevron_left,
                onPressed: () =>
                    _popOrGo(context, _projectPath(widget.projectId)),
              ),
              actions: [
                IconButton(
                  tooltip: 'Refresh',
                  onPressed: _refresh,
                  icon: const Icon(Icons.refresh),
                ),
              ],
            ),
            body: _MobileBackdrop(
              opacity: 0.06,
              child: SafeArea(
                top: false,
                child: _AsyncDetailsView(
                  snapshot: snapshot,
                  builder: (context, details) {
                    final workflow = _MobileWorkflowState.fromDetails(details);
                    return ListView(
                      padding: const EdgeInsets.fromLTRB(18, 24, 18, 32),
                      children: [
                        _ReconstructionStageCard(
                          state: workflow,
                          onCapture: () => _pushMobileRoute(
                            context,
                            _capturePath(
                              widget.projectId,
                              roleId: workflow.nextRequiredRole?.id,
                            ),
                          ),
                          onRefresh: _refresh,
                          onPreview: () =>
                              context.go(_previewPath(widget.projectId)),
                        ),
                        const SizedBox(height: 16),
                        if (workflow.sourceComplete && !workflow.editReady) ...[
                          _ReconstructionDesktopHandoffCard(
                            projectId: widget.projectId,
                          ),
                          const SizedBox(height: 16),
                        ],
                        _HandoffNote(
                          icon: workflow.editReady
                              ? Icons.map_outlined
                              : Icons.desktop_windows_outlined,
                          text: workflow.editReady
                              ? 'Mobile shows the completed 2D layout only. Use desktop web for furniture placement changes and 3D editing.'
                              : 'Reconstruction runs and adjustments are performed on desktop web only. Mobile shows status updates and desktop link guidance.',
                        ),
                      ],
                    );
                  },
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _ReconstructionStageCard extends StatelessWidget {
  const _ReconstructionStageCard({
    required this.state,
    required this.onCapture,
    required this.onRefresh,
    required this.onPreview,
  });

  final _MobileWorkflowState state;
  final VoidCallback onCapture;
  final VoidCallback onRefresh;
  final VoidCallback onPreview;

  @override
  Widget build(BuildContext context) {
    final (:tone, :title, :body, :action) = _content();
    return _NoticeCard(tone: tone, title: title, body: body, action: action);
  }

  ({Color tone, String title, String body, Widget action}) _content() {
    if (!state.sourceComplete) {
      return (
        tone: _warning,
        title: 'Source step required',
        body:
            'Only ${state.uploadedRequiredCount} of ${state.requiredTotal} required sources are ready. '
            'Capture the remaining ${state.missingRequiredCount} angles before starting reconstruction.',
        action: OutlinedButton.icon(
          onPressed: onCapture,
          icon: const Icon(Icons.photo_camera_outlined),
          label: const Text('Capture remaining angles'),
        ),
      );
    }

    if (state.editReady) {
      return (
        tone: _success,
        title: 'Reconstruction complete',
        body:
            'Reconstruction results are ready. View the 2D layout on mobile, and use desktop web for placement edits and 3D editing.',
        action: FilledButton.icon(
          onPressed: onPreview,
          icon: const Icon(Icons.map_outlined),
          label: const Text('2D preview'),
        ),
      );
    }

    if (state.reconstructionNeedsReview) {
      return (
        tone: _warning,
        title: 'Reconstruction needs review',
        body:
            'Wall, corner, and scale candidates require review. Open the editor in a desktop web browser to calibrate and save, then refresh status on mobile.',
        action: OutlinedButton.icon(
          onPressed: onRefresh,
          icon: const Icon(Icons.refresh),
          label: const Text('Refresh status'),
        ),
      );
    }

    if (state.reconstructionFailed) {
      return (
        tone: _danger,
        title: state.reconstructionStatusLabel,
        body: switch (state.reconstructionStatus) {
          'timeout' =>
            'Reconstruction timed out. Open the web editor on a computer to inspect the input images, retry, and refresh status.',
          'cancelled' =>
            'Reconstruction was cancelled. Restart reconstruction from desktop web if needed.',
          _ =>
            'Reconstruction failed. Check source image quality and room dimensions, then retry on desktop web.',
        },
        action: OutlinedButton.icon(
          onPressed: onRefresh,
          icon: const Icon(Icons.refresh),
          label: const Text('Refresh status'),
        ),
      );
    }

    if (state.reconstructionInProgress) {
      return (
        tone: _primary,
        title: state.reconstructionStatusLabel,
        body: switch (state.reconstructionStatus) {
          'uploading' =>
            'Source images are uploading as reconstruction inputs. Mobile shows status updates while calibration happens on desktop web.',
          'processing' =>
            'Reconstruction is processing. Once finished, you can view the 2D layout on mobile and refine it on desktop web.',
          'retrying' =>
            'Reconstruction retry is running. Refresh status once completed.',
          _ =>
            'All 8 required sources are ready. Run reconstruction and calibration on desktop web, and check status on mobile.',
        },
        action: OutlinedButton.icon(
          onPressed: onRefresh,
          icon: const Icon(Icons.refresh),
          label: const Text('Refresh status'),
        ),
      );
    }

    return (
      tone: _warning,
      title: 'Reconstruction pending',
      body:
          'All 8 required sources are ready. Open the web app on a computer to start reconstruction. Once finished, you can view the 2D layout on mobile.',
      action: OutlinedButton.icon(
        onPressed: onRefresh,
        icon: const Icon(Icons.refresh),
        label: const Text('Refresh status'),
      ),
    );
  }
}

class _ModelPreviewScreen extends StatefulWidget {
  const _ModelPreviewScreen({
    required this.projectId,
    required this.projectApi,
  });

  final String projectId;
  final ProjectApi projectApi;

  @override
  State<_ModelPreviewScreen> createState() => _ModelPreviewScreenState();
}

class _ModelPreviewScreenState extends State<_ModelPreviewScreen> {
  late Future<_ProjectDetails> _detailsFuture;

  @override
  void initState() {
    super.initState();
    _detailsFuture = _loadDetails();
  }

  Future<_ProjectDetails> _loadDetails() async {
    final project = await widget.projectApi.getProject(widget.projectId);
    RoomDimensions? dimensions;
    CaptureSessionSnapshot? captureSnapshot;
    try {
      dimensions = await widget.projectApi.getRoomDimensions(
        projectId: widget.projectId,
      );
      captureSnapshot = await widget.projectApi.loadLatestCaptureSession(
        projectId: widget.projectId,
      );
    } catch (_) {
      captureSnapshot = null;
    }
    return _ProjectDetails(
      project: project,
      dimensions: dimensions,
      captureSnapshot: captureSnapshot,
    );
  }

  Future<void> _copyDesktopLink(BuildContext context) async {
    await _copyProjectLink(context, _desktopEditorLink(widget.projectId));
  }

  Widget _buildLockedPreviewScaffold(
    BuildContext context,
    AsyncSnapshot<_ProjectDetails> snapshot,
    _MobileWorkflowState? workflow,
  ) {
    return Scaffold(
      appBar: _MobileTopBar(
        title: const Text('2D view'),
        workflow: workflow,
        leading: _RoundIconButton(
          tooltip: 'Back',
          icon: Icons.chevron_left,
          onPressed: () => _popOrGo(context, _projectPath(widget.projectId)),
        ),
        actions: const [SizedBox(width: 42)],
      ),
      body: _MobileBackdrop(
        opacity: 0.06,
        child: SafeArea(
          top: false,
          child: _AsyncDetailsView(
            snapshot: snapshot,
            builder: (context, details) {
              final workflow = _MobileWorkflowState.fromDetails(details);
              final sourceLocked = !workflow.sourceComplete;
              return ListView(
                padding: const EdgeInsets.fromLTRB(18, 24, 18, 32),
                children: [
                  Text(
                    details.project.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.titleLarge?.copyWith(
                      color: _ink,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                  const SizedBox(height: 14),
                  _NoticeCard(
                    tone: sourceLocked ? _warning : workflow.reconstructionTone,
                    title: sourceLocked ? 'Source step required' : 'Reconstruction step required',
                    body: sourceLocked
                        ? 'Only ${workflow.uploadedRequiredCount} of ${workflow.requiredTotal} required sources are ready. 2D preview opens after all sources are ready and reconstruction completes.'
                        : 'Current status: ${workflow.reconstructionStatusLabel}. 2D preview is unavailable until reconstruction succeeds or a saved floor plan is confirmed.',
                    action: OutlinedButton.icon(
                      onPressed: () => context.go(
                        sourceLocked
                            ? _capturePath(
                                widget.projectId,
                                roleId: workflow.nextRequiredRole?.id,
                              )
                            : _reconstructionPath(widget.projectId),
                      ),
                      icon: Icon(
                        sourceLocked
                            ? Icons.photo_camera_outlined
                            : Icons.sync_outlined,
                      ),
                      label: Text(sourceLocked ? 'Capture sources' : 'View reconstruction'),
                    ),
                  ),
                  const SizedBox(height: 16),
                  _HandoffNote(
                    icon: Icons.lock_outline,
                    text: 'Mobile 2D view opens only after the previous steps are completed.',
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return _BackFallbackScope(
      fallbackLocation: _projectPath(widget.projectId),
      child: FutureBuilder<_ProjectDetails>(
        future: _detailsFuture,
        builder: (context, snapshot) {
          final details = snapshot.data;
          final workflow = details == null
              ? null
              : _MobileWorkflowState.fromDetails(details);
          if (workflow?.editReady != true) {
            return _buildLockedPreviewScaffold(context, snapshot, workflow);
          }
          return Scaffold(
            appBar: _MobileTopBar(
              title: Text(
                details?.project.name ?? '2D view',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
              workflow: workflow,
              leading: _RoundIconButton(
                tooltip: 'Back',
                icon: Icons.chevron_left,
                onPressed: () =>
                    _popOrGo(context, _projectPath(widget.projectId)),
              ),
              actions: [
                IconButton(
                  tooltip: 'Desktop link',
                  onPressed: () => unawaited(_copyDesktopLink(context)),
                  icon: const Icon(Icons.desktop_windows_outlined),
                ),
              ],
            ),
            body: _MobileBackdrop(
              opacity: 0.06,
              child: SafeArea(
                top: false,
                child: _Mobile2DLayoutViewer(
                  projectId: widget.projectId,
                  projectApi: widget.projectApi,
                  details: details!,
                  onDesktopLink: () => unawaited(_copyDesktopLink(context)),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _Mobile2DLayoutViewer extends StatefulWidget {
  const _Mobile2DLayoutViewer({
    required this.projectId,
    required this.projectApi,
    required this.details,
    required this.onDesktopLink,
  });

  final String projectId;
  final ProjectApi projectApi;
  final _ProjectDetails details;
  final VoidCallback onDesktopLink;

  @override
  State<_Mobile2DLayoutViewer> createState() => _Mobile2DLayoutViewerState();
}

class _Mobile2DLayoutViewerState extends State<_Mobile2DLayoutViewer> {
  late Future<SavedLayout?> _layoutFuture;
  List<_Mobile2DFurnitureItem> _items = const [];
  String? _selectedId;
  String? _status;

  @override
  void initState() {
    super.initState();
    _layoutFuture = _loadLayout();
  }

  Future<SavedLayout?> _loadLayout() async {
    try {
      final layout = await widget.projectApi.loadLatestLayout(
        projectId: widget.projectId,
      );
      _items = _Mobile2DFurnitureItem.fromSavedLayout(layout);
      _selectedId = _items.isEmpty ? null : _items.first.id;
      return layout;
    } catch (error) {
      _status = 'No saved 2D layout found. Complete reconstruction on desktop web and reopen.';
      return null;
    }
  }

  _Mobile2DFurnitureItem? get _selectedItem {
    for (final item in _items) {
      if (item.id == _selectedId) return item;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<SavedLayout?>(
      future: _layoutFuture,
      builder: (context, snapshot) {
        final layout = snapshot.data;
        final metrics = _Room2DMetrics.from(
          layout?.roomDimensions,
          widget.details.dimensions,
        );
        final floorPlan = _Mobile2DFloorPlan.fromLayout(layout, metrics);
        final selected = _selectedItem;

        return ListView(
          key: const ValueKey('mobile-2d-layout-list'),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          children: [
            Text(
              '2D layout',
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                color: _ink,
                fontWeight: FontWeight.w900,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'View the completed 2D layout. Tap an item to inspect its position and size, and edit the layout on desktop web.',
              style: const TextStyle(color: _muted, height: 1.45),
            ),
            const SizedBox(height: 14),
            if (snapshot.connectionState == ConnectionState.waiting)
              const _LoadingPanel(label: 'Loading 2D layout')
            else ...[
              _Mobile2DCanvas(
                metrics: metrics,
                floorPlan: floorPlan,
                items: _items,
                selectedId: _selectedId,
                onSelect: (itemId) => setState(() => _selectedId = itemId),
              ),
              const SizedBox(height: 14),
              _Mobile2DFloorPlanSummary(floorPlan: floorPlan, metrics: metrics),
              const SizedBox(height: 14),
              if (_items.isEmpty)
                _NoticeCard(
                  tone: _warning,
                  title: 'No items to display',
                  body: 'No saved furniture items yet. Complete reconstruction and placement on desktop web, then reopen.',
                  action: OutlinedButton.icon(
                    onPressed: widget.onDesktopLink,
                    icon: const Icon(Icons.desktop_windows_outlined),
                    label: const Text('Copy desktop link'),
                  ),
                )
              else
                Column(
                  children: [
                    _Mobile2DFurnitureList(
                      items: _items,
                      selectedId: _selectedId,
                      onSelect: (itemId) =>
                          setState(() => _selectedId = itemId),
                    ),
                    const SizedBox(height: 14),
                    _Mobile2DSelectionSummary(
                      item: selected,
                      itemCount: _items.length,
                    ),
                  ],
                ),
            ],
            if (_status != null) ...[
              const SizedBox(height: 14),
              _NoticeCard(tone: _primary, title: 'Status', body: _status!),
            ],
            const SizedBox(height: 14),
            _HandoffNote(
              icon: Icons.desktop_windows_outlined,
              text: 'Use the desktop web editor to adjust furniture placement, add items, view in 3D, or calibrate dimensions.',
            ),
            const SizedBox(height: 14),
            _DesktopConnectCard(projectId: widget.projectId),
          ],
        );
      },
    );
  }
}

class _Mobile2DCanvas extends StatelessWidget {
  const _Mobile2DCanvas({
    required this.metrics,
    required this.floorPlan,
    required this.items,
    required this.selectedId,
    required this.onSelect,
  });

  final _Room2DMetrics metrics;
  final _Mobile2DFloorPlan floorPlan;
  final List<_Mobile2DFurnitureItem> items;
  final String? selectedId;
  final ValueChanged<String> onSelect;

  @override
  Widget build(BuildContext context) {
    final aspect = metrics.widthMeters / metrics.depthMeters;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFF090B0D),
        border: Border.all(color: _borderStrong),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: AspectRatio(
          aspectRatio: aspect.clamp(0.62, 1.45).toDouble(),
          child: LayoutBuilder(
            builder: (context, constraints) {
              const padding = 18.0;
              final scale = math.min(
                (constraints.maxWidth - padding * 2) / metrics.widthMeters,
                (constraints.maxHeight - padding * 2) / metrics.depthMeters,
              );
              final roomWidth = metrics.widthMeters * scale;
              final roomDepth = metrics.depthMeters * scale;
              final roomLeft = (constraints.maxWidth - roomWidth) / 2;
              final roomTop = (constraints.maxHeight - roomDepth) / 2;

              return Stack(
                children: [
                  Positioned.fill(
                    child: CustomPaint(
                      painter: _Mobile2DFloorPlanPainter(
                        metrics: metrics,
                        floorPlan: floorPlan,
                        roomRect: Rect.fromLTWH(
                          roomLeft,
                          roomTop,
                          roomWidth,
                          roomDepth,
                        ),
                        scale: scale,
                      ),
                    ),
                  ),
                  Positioned(
                    left: roomLeft + 10,
                    top: roomTop + 10,
                    child: Text(
                      '${metrics.widthMeters.toStringAsFixed(1)} x ${metrics.depthMeters.toStringAsFixed(1)} m',
                      style: const TextStyle(
                        color: _dim,
                        fontSize: 11,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                  for (final item in items)
                    _Mobile2DFurnitureWidget(
                      item: item,
                      selected: item.id == selectedId,
                      roomOffset: Offset(roomLeft, roomTop),
                      scale: scale,
                      onSelect: onSelect,
                    ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}

class _Mobile2DFloorPlanPainter extends CustomPainter {
  const _Mobile2DFloorPlanPainter({
    required this.metrics,
    required this.floorPlan,
    required this.roomRect,
    required this.scale,
  });

  final _Room2DMetrics metrics;
  final _Mobile2DFloorPlan floorPlan;
  final Rect roomRect;
  final double scale;

  @override
  void paint(Canvas canvas, Size size) {
    final fill = Paint()
      ..color = Colors.white.withValues(alpha: 0.035)
      ..style = PaintingStyle.fill;
    final outline = Paint()
      ..color = _borderStrong
      ..strokeWidth = 1.4
      ..style = PaintingStyle.stroke;
    final grid = Paint()
      ..color = Colors.white.withValues(alpha: 0.055)
      ..strokeWidth = 0.8
      ..style = PaintingStyle.stroke;
    final wall = Paint()
      ..color = Colors.white.withValues(alpha: 0.64)
      ..strokeWidth = 2.2
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..style = PaintingStyle.stroke;
    final door = Paint()
      ..color = _warning
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke;
    final window = Paint()
      ..color = _primary
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke;
    final corner = Paint()
      ..color = _success
      ..style = PaintingStyle.fill;

    final roomPath = _pathFromPoints(floorPlan.points);
    canvas.drawPath(roomPath, fill);
    canvas.drawPath(roomPath, outline);

    for (var x = 1.0; x < metrics.widthMeters; x += 1) {
      final start = _pointToCanvas(Offset(x, 0));
      final end = _pointToCanvas(Offset(x, metrics.depthMeters));
      canvas.drawLine(start, end, grid);
    }
    for (var y = 1.0; y < metrics.depthMeters; y += 1) {
      final start = _pointToCanvas(Offset(0, y));
      final end = _pointToCanvas(Offset(metrics.widthMeters, y));
      canvas.drawLine(start, end, grid);
    }

    for (var index = 0; index < floorPlan.points.length; index += 1) {
      final start = _pointToCanvas(floorPlan.points[index]);
      final end = _pointToCanvas(
        floorPlan.points[(index + 1) % floorPlan.points.length],
      );
      canvas.drawLine(start, end, wall);
      canvas.drawCircle(start, 3.4, corner);
    }

    for (final fixture in floorPlan.fixtures) {
      final paint = fixture.category == 'window' ? window : door;
      final center = _pointToCanvas(fixture.position);
      final length = math.max(14.0, fixture.lengthMeters * scale);
      final angle = fixture.rotationDegrees * math.pi / 180;
      final direction = Offset(math.cos(angle), math.sin(angle));
      final start = center - direction * (length / 2);
      final end = center + direction * (length / 2);
      canvas.drawLine(start, end, paint);
    }
  }

  Path _pathFromPoints(List<Offset> points) {
    final path = Path();
    if (points.isEmpty) {
      path.addRRect(
        RRect.fromRectAndRadius(roomRect, const Radius.circular(8)),
      );
      return path;
    }
    path.moveTo(
      _pointToCanvas(points.first).dx,
      _pointToCanvas(points.first).dy,
    );
    for (final point in points.skip(1)) {
      final canvasPoint = _pointToCanvas(point);
      path.lineTo(canvasPoint.dx, canvasPoint.dy);
    }
    path.close();
    return path;
  }

  Offset _pointToCanvas(Offset point) {
    return Offset(
      roomRect.left + point.dx * scale,
      roomRect.top + point.dy * scale,
    );
  }

  @override
  bool shouldRepaint(covariant _Mobile2DFloorPlanPainter oldDelegate) {
    return oldDelegate.metrics != metrics ||
        oldDelegate.floorPlan != floorPlan ||
        oldDelegate.roomRect != roomRect ||
        oldDelegate.scale != scale;
  }
}

class _Mobile2DFurnitureWidget extends StatelessWidget {
  const _Mobile2DFurnitureWidget({
    required this.item,
    required this.selected,
    required this.roomOffset,
    required this.scale,
    required this.onSelect,
  });

  final _Mobile2DFurnitureItem item;
  final bool selected;
  final Offset roomOffset;
  final double scale;
  final ValueChanged<String> onSelect;

  @override
  Widget build(BuildContext context) {
    final width = math.max(28.0, item.widthMeters * scale);
    final height = math.max(28.0, item.depthMeters * scale);
    final center = Offset(
      roomOffset.dx + item.x * scale,
      roomOffset.dy + item.y * scale,
    );
    final color = _colorFromHex(item.colorHex);

    return Positioned(
      left: center.dx - width / 2,
      top: center.dy - height / 2,
      width: width,
      height: height,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => onSelect(item.id),
        child: Transform.rotate(
          angle: item.rotationDegrees * math.pi / 180,
          child: Semantics(
            button: true,
            label: 'View ${item.label} in 2D',
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: color.withValues(alpha: selected ? 0.78 : 0.54),
                border: Border.all(
                  color: selected
                      ? _primary
                      : Colors.white.withValues(alpha: 0.52),
                  width: selected ? 2 : 1,
                ),
                borderRadius: BorderRadius.circular(7),
              ),
              child: Center(
                child: Text(
                  item.shortLabel,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 10.5,
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Mobile2DFurnitureList extends StatelessWidget {
  const _Mobile2DFurnitureList({
    required this.items,
    required this.selectedId,
    required this.onSelect,
  });

  final List<_Mobile2DFurnitureItem> items;
  final String? selectedId;
  final ValueChanged<String> onSelect;

  @override
  Widget build(BuildContext context) {
    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.list_alt_outlined, color: _primary, size: 18),
              const SizedBox(width: 8),
              Text(
                'Furniture list ${items.length}',
                style: const TextStyle(
                  color: _ink,
                  fontWeight: FontWeight.w900,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          for (final item in items) ...[
            _Mobile2DFurnitureListRow(
              item: item,
              selected: item.id == selectedId,
              onTap: () => onSelect(item.id),
            ),
            if (item != items.last) const SizedBox(height: 8),
          ],
        ],
      ),
    );
  }
}

class _Mobile2DFurnitureListRow extends StatelessWidget {
  const _Mobile2DFurnitureListRow({
    required this.item,
    required this.selected,
    required this.onTap,
  });

  final _Mobile2DFurnitureItem item;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final color = _colorFromHex(item.colorHex);
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: selected
              ? _primary.withValues(alpha: 0.13)
              : Colors.white.withValues(alpha: 0.035),
          border: Border.all(color: selected ? _primary : _border),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
          child: Row(
            children: [
              DecoratedBox(
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.75),
                  borderRadius: BorderRadius.circular(5),
                ),
                child: const SizedBox(width: 18, height: 18),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      item.label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: _ink,
                        fontWeight: FontWeight.w900,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${_mobileFurnitureLabel(item.category)} · ${item.widthMeters.toStringAsFixed(1)} x ${item.depthMeters.toStringAsFixed(1)} m',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: _muted, fontSize: 12),
                    ),
                  ],
                ),
              ),
              if (selected)
                const Icon(Icons.check_circle, color: _primary, size: 18)
              else
                const Icon(Icons.chevron_right, color: _dim, size: 18),
            ],
          ),
        ),
      ),
    );
  }
}

class _Mobile2DFloorPlanSummary extends StatelessWidget {
  const _Mobile2DFloorPlanSummary({
    required this.floorPlan,
    required this.metrics,
  });

  final _Mobile2DFloorPlan floorPlan;
  final _Room2DMetrics metrics;

  @override
  Widget build(BuildContext context) {
    final doors = floorPlan.fixtures
        .where((fixture) => fixture.category == 'door')
        .length;
    final windows = floorPlan.fixtures
        .where((fixture) => fixture.category == 'window')
        .length;
    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'Floor plan summary',
            style: TextStyle(color: _ink, fontWeight: FontWeight.w900),
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              _summaryChip(
                Icons.crop_square,
                '${metrics.widthMeters.toStringAsFixed(1)} x ${metrics.depthMeters.toStringAsFixed(1)} m',
              ),
              _summaryChip(
                Icons.polyline_outlined,
                'Corners ${floorPlan.points.length}',
              ),
              _summaryChip(Icons.door_front_door_outlined, 'Doors $doors'),
              _summaryChip(Icons.window_outlined, 'Windows $windows'),
              if (floorPlan.qualityStatus != null)
                _summaryChip(
                  Icons.verified_outlined,
                  _qualityStatusLabel(floorPlan.qualityStatus!),
                ),
            ],
          ),
          if (floorPlan.warnings.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(
              floorPlan.warnings.take(2).join(' · '),
              style: const TextStyle(color: _warning, fontSize: 12.5),
            ),
          ],
        ],
      ),
    );
  }

  Widget _summaryChip(IconData icon, String label) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.045),
        border: Border.all(color: _border),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 14, color: _primary),
            const SizedBox(width: 6),
            Text(
              label,
              style: const TextStyle(
                color: _ink,
                fontSize: 12,
                fontWeight: FontWeight.w800,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Mobile2DSelectionSummary extends StatelessWidget {
  const _Mobile2DSelectionSummary({
    required this.item,
    required this.itemCount,
  });

  final _Mobile2DFurnitureItem? item;
  final int itemCount;

  @override
  Widget build(BuildContext context) {
    final selected = item;
    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            selected == null ? 'Item details' : selected.label,
            style: const TextStyle(color: _ink, fontWeight: FontWeight.w900),
          ),
          const SizedBox(height: 6),
          Text(
            selected == null
                ? 'Showing $itemCount items. Tap an item on the canvas to inspect its details.'
                : 'View only on mobile. Make placement changes on desktop web.',
            style: const TextStyle(color: _muted, fontSize: 12.5),
          ),
          if (selected != null) ...[
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _chip(
                  Icons.place_outlined,
                  'Position ${selected.x.toStringAsFixed(1)}, ${selected.y.toStringAsFixed(1)} m',
                ),
                _chip(
                  Icons.straighten,
                  '${selected.widthMeters.toStringAsFixed(1)} x ${selected.depthMeters.toStringAsFixed(1)} m',
                ),
                _chip(
                  Icons.rotate_right,
                  '${selected.rotationDegrees.round()}°',
                ),
                _chip(
                  Icons.category_outlined,
                  _mobileFurnitureLabel(selected.category),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _chip(IconData icon, String label) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.05),
        border: Border.all(color: _border),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 14, color: _primary),
            const SizedBox(width: 6),
            Text(
              label,
              style: const TextStyle(
                color: _ink,
                fontSize: 12,
                fontWeight: FontWeight.w800,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Mobile2DFurnitureItem {
  const _Mobile2DFurnitureItem({
    required this.id,
    required this.category,
    required this.label,
    required this.x,
    required this.y,
    required this.widthMeters,
    required this.depthMeters,
    required this.heightMeters,
    required this.rotationDegrees,
    required this.colorHex,
    required this.locked,
  });

  final String id;
  final String category;
  final String label;
  final double x;
  final double y;
  final double widthMeters;
  final double depthMeters;
  final double heightMeters;
  final double rotationDegrees;
  final String colorHex;
  final bool locked;

  String get shortLabel {
    final trimmed = label.trim();
    if (trimmed.isEmpty) {
      return category.substring(0, math.min(2, category.length));
    }
    return trimmed.substring(0, math.min(2, trimmed.length));
  }

  static List<_Mobile2DFurnitureItem> fromSavedLayout(SavedLayout layout) {
    final items = <_Mobile2DFurnitureItem>[];
    for (final value in layout.furnitureObjects) {
      final item = _Mobile2DFurnitureItem.fromJson(value);
      if (item != null) items.add(item);
    }
    return items;
  }

  static _Mobile2DFurnitureItem? fromJson(Object? value) {
    if (value is! Map) return null;
    final json = Map<String, Object?>.from(value);
    final size = _recordValue(json['size']);
    final position = _recordValue(json['position']);
    final id = json['id']?.toString();
    if (id == null || id.isEmpty) return null;
    final category = json['category']?.toString() ?? 'furniture';
    return _Mobile2DFurnitureItem(
      id: id,
      category: category,
      label: json['label']?.toString() ?? _mobileFurnitureLabel(category),
      x: _numberValue(position['x'], 1),
      y: _numberValue(position['y'], 1),
      widthMeters: _numberValue(size['width_meters'], 0.8),
      depthMeters: _numberValue(size['depth_meters'], 0.8),
      heightMeters: _numberValue(size['height_meters'], 0.8),
      rotationDegrees: _numberValue(json['rotation_degrees'], 0),
      colorHex: json['color']?.toString() ?? '#64748b',
      locked: json['locked'] is bool ? json['locked'] as bool : false,
    );
  }
}

class _Mobile2DFloorPlan {
  const _Mobile2DFloorPlan({
    required this.points,
    required this.fixtures,
    required this.qualityStatus,
    required this.warnings,
  });

  final List<Offset> points;
  final List<_Mobile2DFixture> fixtures;
  final String? qualityStatus;
  final List<String> warnings;

  static _Mobile2DFloorPlan fromLayout(
    SavedLayout? layout,
    _Room2DMetrics metrics,
  ) {
    final floorPlan = layout?.floorPlan;
    final points = _floorPlanPoints(floorPlan);
    return _Mobile2DFloorPlan(
      points: points.length >= 3 ? points : _fallbackRoomPoints(metrics),
      fixtures: _floorPlanFixtures(floorPlan),
      qualityStatus: floorPlan?['quality_status']?.toString(),
      warnings: _listValue(
        floorPlan?['warnings'],
      ).map((value) => value.toString()).toList(),
    );
  }
}

class _Mobile2DFixture {
  const _Mobile2DFixture({
    required this.category,
    required this.position,
    required this.lengthMeters,
    required this.rotationDegrees,
  });

  final String category;
  final Offset position;
  final double lengthMeters;
  final double rotationDegrees;
}

class _Room2DMetrics {
  const _Room2DMetrics({required this.widthMeters, required this.depthMeters});

  final double widthMeters;
  final double depthMeters;

  static _Room2DMetrics from(
    Map<String, Object?>? roomDimensions,
    RoomDimensions? fallback,
  ) {
    return _Room2DMetrics(
      widthMeters: _numberValue(
        roomDimensions?['width_value'],
        fallback?.widthValue ?? 5.2,
      ).clamp(1.0, 20.0).toDouble(),
      depthMeters: _numberValue(
        roomDimensions?['depth_value'],
        fallback?.depthValue ?? 6.0,
      ).clamp(1.0, 20.0).toDouble(),
    );
  }
}

List<Offset> _floorPlanPoints(Map<String, Object?>? floorPlan) {
  if (floorPlan == null) return const [];
  final metricGeometry = _recordValue(floorPlan['metric_geometry']);
  final candidates = [
    floorPlan['floor_polygon'],
    floorPlan['points'],
    metricGeometry['points'],
  ];
  for (final candidate in candidates) {
    final points = _listValue(
      candidate,
    ).map(_point2DValue).whereType<Offset>().toList();
    if (points.length >= 3) return points;
  }
  return const [];
}

List<Offset> _fallbackRoomPoints(_Room2DMetrics metrics) {
  return [
    Offset.zero,
    Offset(metrics.widthMeters, 0),
    Offset(metrics.widthMeters, metrics.depthMeters),
    Offset(0, metrics.depthMeters),
  ];
}

List<_Mobile2DFixture> _floorPlanFixtures(Map<String, Object?>? floorPlan) {
  if (floorPlan == null) return const [];
  final fixtures = <_Mobile2DFixture>[];
  final directLists = [
    floorPlan['structural_fixtures'],
    floorPlan['fixtures'],
    floorPlan['openings'],
  ];
  for (final list in directLists) {
    for (final value in _listValue(list)) {
      final fixture = _fixtureValue(value);
      if (fixture != null) fixtures.add(fixture);
    }
  }
  for (final wallValue in _listValue(floorPlan['walls'])) {
    final wall = _recordValue(wallValue);
    final wallFixture = _fixtureValue(wall);
    if (wallFixture != null) fixtures.add(wallFixture);
    for (final key in const ['fixtures', 'openings']) {
      for (final value in _listValue(wall[key])) {
        final fixture = _fixtureValue(value);
        if (fixture != null) fixtures.add(fixture);
      }
    }
  }
  return fixtures;
}

_Mobile2DFixture? _fixtureValue(Object? value) {
  final json = _recordValue(value);
  if (json.isEmpty) return null;
  final category = (json['category'] ?? json['type'] ?? '').toString();
  if (category != 'door' && category != 'window') return null;
  final position =
      _point2DValue(json['position_m']) ??
      _point2DValue(json['position']) ??
      _point2DValue(json['center']);
  if (position == null) return null;
  final size = _recordValue(json['size_m']).isNotEmpty
      ? _recordValue(json['size_m'])
      : _recordValue(json['size']);
  final length = math.max(
    _numberValue(size['x'] ?? size['width_meters'] ?? size['width'], 0.8),
    _numberValue(size['z'] ?? size['depth_meters'] ?? size['depth'], 0.2),
  );
  return _Mobile2DFixture(
    category: category,
    position: position,
    lengthMeters: length,
    rotationDegrees: _numberValue(
      json['rotation_degrees'] ??
          json['rotation_deg'] ??
          json['rotationDegrees'],
      0,
    ),
  );
}

Offset? _point2DValue(Object? value) {
  final json = _recordValue(value);
  if (json.isEmpty) return null;
  final x = json['x'];
  final y = json['y'] ?? json['z'];
  if (x is! num || y is! num) return null;
  return Offset(x.toDouble(), y.toDouble());
}

List<Object?> _listValue(Object? value) {
  return value is List ? value.cast<Object?>() : const [];
}

Map<String, Object?> _recordValue(Object? value) {
  return value is Map ? Map<String, Object?>.from(value) : {};
}

double _numberValue(Object? value, double fallback) {
  return value is num ? value.toDouble() : fallback;
}

String _mobileFurnitureLabel(String category) {
  return switch (category) {
    'bed' => 'Bed',
    'desk' => 'Desk',
    'table' => 'Table',
    'sofa' => 'Sofa',
    'chair' => 'Chair',
    'wardrobe' => 'Wardrobe',
    'dresser' => 'Dresser',
    'nightstand' => 'Nightstand',
    'shelf' => 'Shelf',
    'cabinet' => 'Cabinet',
    'human' => 'Human',
    _ => 'Furniture',
  };
}

String _qualityStatusLabel(String status) {
  return switch (status) {
    'success' || 'succeeded' => 'Quality verified',
    'review_required' => 'Needs review',
    'failed' => 'Quality failed',
    _ => status,
  };
}

Color _colorFromHex(String value) {
  final hex = value.replaceFirst('#', '');
  if (hex.length != 6) return const Color(0xFF64748B);
  final colorValue = int.tryParse('FF$hex', radix: 16);
  if (colorValue == null) return const Color(0xFF64748B);
  return Color(colorValue);
}

class _ProjectDetails {
  const _ProjectDetails({
    required this.project,
    required this.dimensions,
    required this.captureSnapshot,
  });

  final RoomProject project;
  final RoomDimensions? dimensions;
  final CaptureSessionSnapshot? captureSnapshot;
}

enum _MobileWorkflowStep { source, reconstruction, edit }

class _MobileWorkflowState {
  const _MobileWorkflowState({
    required this.uploadedRequiredRoleIds,
    required this.filledRequiredRoleIds,
    required this.requiredTotal,
    required this.reconstructionStatus,
    required this.hasFloorPlan,
  });

  factory _MobileWorkflowState.fromDetails(_ProjectDetails details) {
    final uploadedRequiredRoleIds = _uploadedRequiredRoleIds(
      details.captureSnapshot,
    );
    return _MobileWorkflowState(
      uploadedRequiredRoleIds: uploadedRequiredRoleIds,
      filledRequiredRoleIds: {
        ...uploadedRequiredRoleIds,
        ..._pendingRequiredRoleIds(details.project.id),
      },
      requiredTotal: _requiredGuidedCaptureRoles.length,
      reconstructionStatus: details.project.currentReconstructionStatus,
      hasFloorPlan: details.project.latestFloorPlanId != null,
    );
  }

  final Set<String> uploadedRequiredRoleIds;
  final Set<String> filledRequiredRoleIds;
  final int requiredTotal;
  final String? reconstructionStatus;
  final bool hasFloorPlan;

  int get uploadedRequiredCount => uploadedRequiredRoleIds.length;
  int get filledRequiredCount => filledRequiredRoleIds.length;
  int get missingRequiredCount =>
      math.max(0, requiredTotal - uploadedRequiredCount);

  bool get sourceComplete =>
      canOpen2DPreview ||
      (requiredTotal > 0 && uploadedRequiredCount >= requiredTotal);

  bool get canOpen2DPreview {
    return hasFloorPlan ||
        const {'created', 'succeeded'}.contains(reconstructionStatus);
  }

  bool get reconstructionComplete => canOpen2DPreview;

  bool get editReady => reconstructionComplete;

  bool get reconstructionStarted => reconstructionStatus != null;

  bool get reconstructionNeedsReview =>
      reconstructionStatus == 'review_required';

  bool get reconstructionFailed {
    return const {
      'failed',
      'timeout',
      'cancelled',
    }.contains(reconstructionStatus);
  }

  bool get reconstructionInProgress {
    return const {
      'created',
      'uploading',
      'processing',
      'retrying',
    }.contains(reconstructionStatus);
  }

  _MobileWorkflowStep get activeStep {
    if (!sourceComplete) return _MobileWorkflowStep.source;
    if (!reconstructionComplete) return _MobileWorkflowStep.reconstruction;
    return _MobileWorkflowStep.edit;
  }

  GuidedCaptureRoleInstruction? get nextRequiredRole {
    return _nextRequiredRoleByIds(uploadedRequiredRoleIds);
  }

  double get progressValue {
    const sourceSegmentEnd = 1 / 3;
    const reconstructionSegmentEnd = 2 / 3;

    if (!sourceComplete) {
      if (requiredTotal == 0) return 0;
      return (filledRequiredCount / requiredTotal * sourceSegmentEnd).clamp(
        0.0,
        sourceSegmentEnd,
      );
    }
    if (reconstructionComplete) return 1;
    if (reconstructionNeedsReview) return reconstructionSegmentEnd;
    if (reconstructionInProgress) {
      return sourceSegmentEnd +
          (reconstructionSegmentEnd - sourceSegmentEnd) * 0.68;
    }
    return sourceSegmentEnd;
  }

  String get progressCaption {
    if (!sourceComplete) return 'Sources $filledRequiredCount/$requiredTotal';
    if (reconstructionComplete) return '2D view ready';
    return reconstructionStatusLabel;
  }

  Color get reconstructionTone {
    if (!sourceComplete) return _dim;
    if (reconstructionComplete) return _success;
    if (reconstructionFailed || reconstructionNeedsReview) return _warning;
    if (reconstructionInProgress) return _primary;
    return _warning;
  }

  String get reconstructionStatusLabel {
    if (!sourceComplete) return 'Sources pending';
    if (reconstructionComplete) return 'Reconstruction complete';
    return switch (reconstructionStatus) {
      'created' => 'Reconstruction created',
      'uploading' => 'Uploading',
      'processing' => 'Reconstructing',
      'review_required' => 'Needs review',
      'failed' => 'Reconstruction failed',
      'timeout' => 'Timed out',
      'cancelled' => 'Cancelled',
      'retrying' => 'Retrying',
      _ => 'Reconstruction pending',
    };
  }
}

class _WorkflowTitleProgress extends StatelessWidget {
  const _WorkflowTitleProgress({required this.state});

  final _MobileWorkflowState state;

  @override
  Widget build(BuildContext context) {
    final steps = [
      (
        label: 'Sources',
        complete: state.sourceComplete,
        active: state.activeStep == _MobileWorkflowStep.source,
      ),
      (
        label: 'Reconstruction',
        complete: state.reconstructionComplete,
        active: state.activeStep == _MobileWorkflowStep.reconstruction,
      ),
      (
        label: '2D',
        complete: state.editReady,
        active: state.activeStep == _MobileWorkflowStep.edit,
      ),
    ];

    return Semantics(
      label: 'Progress ${state.progressCaption}',
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Expanded(
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(999),
                    child: LinearProgressIndicator(
                      minHeight: 3,
                      value: state.progressValue,
                      backgroundColor: _borderStrong,
                      valueColor: AlwaysStoppedAnimation<Color>(
                        state.editReady
                            ? _success
                            : state.sourceComplete
                            ? state.reconstructionTone
                            : _primary,
                      ),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 5),
            Row(
              children: [
                for (final step in steps) ...[
                  _WorkflowStepDot(
                    label: step.label,
                    complete: step.complete,
                    active: step.active,
                  ),
                  if (step != steps.last) const SizedBox(width: 8),
                ],
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _WorkflowStepDot extends StatelessWidget {
  const _WorkflowStepDot({
    required this.label,
    required this.complete,
    required this.active,
  });

  final String label;
  final bool complete;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final color = complete
        ? _success
        : active
        ? _primary
        : _dim;
    return Expanded(
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          DecoratedBox(
            decoration: BoxDecoration(color: color, shape: BoxShape.circle),
            child: SizedBox(width: active ? 7 : 5, height: active ? 7 : 5),
          ),
          const SizedBox(width: 4),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: color,
                fontSize: 10,
                fontWeight: active || complete
                    ? FontWeight.w900
                    : FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _AsyncDetailsView extends StatelessWidget {
  const _AsyncDetailsView({required this.snapshot, required this.builder});

  final AsyncSnapshot<_ProjectDetails> snapshot;
  final Widget Function(BuildContext context, _ProjectDetails details) builder;

  @override
  Widget build(BuildContext context) {
    if (snapshot.connectionState == ConnectionState.waiting &&
        snapshot.data == null) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(18, 28, 18, 32),
        children: const [_LoadingPanel(label: 'Loading project details')],
      );
    }

    if (snapshot.hasError || snapshot.data == null) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(18, 28, 18, 32),
        children: [
          _NoticeCard(
            tone: _danger,
            title: 'Unable to open project',
            body: '${snapshot.error ?? 'Unknown error'}',
          ),
          OutlinedButton.icon(
            onPressed: () => context.go('/projects'),
            icon: const Icon(Icons.arrow_back),
            label: const Text('Back to projects'),
          ),
        ],
      );
    }

    return builder(context, snapshot.data!);
  }
}

class _SourceImagesCard extends StatelessWidget {
  const _SourceImagesCard({
    required this.details,
    required this.pendingDrafts,
    required this.uploadingRoleIds,
    required this.uploadErrorsByRole,
    required this.statusMessage,
    required this.statusIsError,
    required this.onSelectRoleImage,
    required this.onCaptureRole,
    required this.onUploadRole,
    required this.onUploadAll,
    required this.onDiscardDraft,
  });

  final _ProjectDetails details;
  final Map<String, _PendingCaptureDraft> pendingDrafts;
  final Set<String> uploadingRoleIds;
  final Map<String, String> uploadErrorsByRole;
  final String? statusMessage;
  final bool statusIsError;
  final ValueChanged<String> onSelectRoleImage;
  final ValueChanged<String> onCaptureRole;
  final ValueChanged<String> onUploadRole;
  final VoidCallback onUploadAll;
  final ValueChanged<String> onDiscardDraft;

  @override
  Widget build(BuildContext context) {
    final images = details.captureSnapshot?.images ?? const <CaptureImage>[];
    final imagesByRole = <String, CaptureImage>{};
    for (final image in images) {
      imagesByRole[image.role] = image;
    }
    final uploadedRequired = _requiredGuidedCaptureRoles
        .where((role) => imagesByRole.containsKey(role.id))
        .length;
    final pendingRequired = pendingDrafts.keys
        .where(_requiredGuidedCaptureRoleIds.contains)
        .length;
    final capturedOrUploadedRoleIds = {
      ...imagesByRole.keys,
      ...pendingDrafts.keys,
    };
    final emptyRequired =
        _requiredGuidedCaptureRoles.length -
        _requiredGuidedCaptureRoleIds
            .intersection(capturedOrUploadedRoleIds)
            .length;
    final extraImages = images.where((image) => image.role == 'extra').toList();
    final activePendingUploads = pendingDrafts.keys
        .where(uploadingRoleIds.contains)
        .length;
    final uploadablePendingCount = pendingDrafts.length - activePendingUploads;

    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                'Source images',
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                  color: _ink,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '$uploadedRequired / ${_requiredGuidedCaptureRoles.length}',
                style: const TextStyle(color: _dim, fontSize: 12.5),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            '$uploadedRequired uploaded · $pendingRequired pending upload · '
            '$emptyRequired empty',
            style: const TextStyle(color: _muted, fontSize: 12.5),
          ),
          if (statusMessage != null && (statusIsError || uploadingRoleIds.isNotEmpty)) ...[
            const SizedBox(height: 10),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: (statusIsError ? _danger : _primary).withValues(alpha: 0.12),
                border: Border.all(
                  color: (statusIsError ? _danger : _primary).withValues(alpha: 0.45),
                ),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Text(
                statusMessage!,
                style: TextStyle(
                  color: statusIsError ? _danger : _ink,
                  fontSize: 12.5,
                  fontWeight: FontWeight.w700,
                  height: 1.35,
                ),
              ),
            ),
          ],
          if (pendingDrafts.isNotEmpty) ...[
            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: uploadablePendingCount == 0 ? null : onUploadAll,
                icon: activePendingUploads > 0
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.cloud_upload_outlined),
                label: Text(
                  uploadErrorsByRole.isNotEmpty
                      ? 'Retry failed uploads'
                      : 'Upload all',
                ),
              ),
            ),
          ],
          const SizedBox(height: 12),
          GridView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: 3,
              mainAxisSpacing: 8,
              crossAxisSpacing: 8,
            ),
            itemCount: 9,
            itemBuilder: (context, index) {
              final roleId = _sourceImageBoardRoleAt(index);
              if (roleId == null) {
                return const _RoomPositionTile();
              }
              final role = _guidedCaptureRoleById(roleId)!;
              return _SourceImageRoleSlot(
                role: role,
                status: _sourceImageSlotStatus(
                  pendingDraft: pendingDrafts[role.id],
                  uploadedImage: imagesByRole[role.id],
                ),
                uploading: uploadingRoleIds.contains(role.id),
                errorMessage: uploadErrorsByRole[role.id],
                onPressed: () => _handleRolePressed(
                  context,
                  role: role,
                  pendingDraft: pendingDrafts[role.id],
                  uploadedImage: imagesByRole[role.id],
                  uploadError: uploadErrorsByRole[role.id],
                ),
              );
            },
          ),
          const SizedBox(height: 18),
          Row(
            children: [
              Text(
                'Extra photos',
                style: Theme.of(context).textTheme.titleSmall?.copyWith(
                  color: _ink,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '+${extraImages.length}',
                style: const TextStyle(color: _dim, fontSize: 12.5),
              ),
            ],
          ),
          const SizedBox(height: 8),
          SizedBox(
            width: 112,
            height: 112,
            child: _SourceImageRoleSlot(
              role: _guidedCaptureRoleById('extra')!,
              status: _sourceImageSlotStatus(
                pendingDraft: pendingDrafts['extra'],
                uploadedImage: extraImages.isEmpty ? null : extraImages.last,
              ),
              uploading: uploadingRoleIds.contains('extra'),
              errorMessage: uploadErrorsByRole['extra'],
              compact: true,
              onPressed: () => _handleRolePressed(
                context,
                role: _guidedCaptureRoleById('extra')!,
                pendingDraft: pendingDrafts['extra'],
                uploadedImage: extraImages.isEmpty ? null : extraImages.last,
                uploadError: uploadErrorsByRole['extra'],
              ),
            ),
          ),
        ],
      ),
    );
  }

  _SourceImageSlotStatus _sourceImageSlotStatus({
    required _PendingCaptureDraft? pendingDraft,
    required CaptureImage? uploadedImage,
  }) {
    if (pendingDraft != null) return _SourceImageSlotStatus.captured;
    if (uploadedImage != null) return _SourceImageSlotStatus.uploaded;
    return _SourceImageSlotStatus.empty;
  }

  void _handleRolePressed(
    BuildContext context, {
    required GuidedCaptureRoleInstruction role,
    required _PendingCaptureDraft? pendingDraft,
    required CaptureImage? uploadedImage,
    String? uploadError,
  }) {
    final roleUploading = uploadingRoleIds.contains(role.id);
    if (pendingDraft == null && uploadedImage == null) {
      _showRoleImageSourceSheet(context, role: role);
      return;
    }

    final demo = captureAngleDemoForRole(role.id);
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: _panel,
      isScrollControlled: true,
      builder: (context) => SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(18),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                _roleShortLabel(role.id),
                style: const TextStyle(
                  color: _ink,
                  fontSize: 18,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                uploadError != null
                    ? 'Upload failed: $uploadError'
                    : pendingDraft != null
                    ? 'Selected/captured · Not uploaded to Firebase yet.'
                    : 'Uploaded to Firebase',
                style: TextStyle(color: uploadError != null ? _danger : _muted),
              ),
              if (demo != null) ...[
                const SizedBox(height: 12),
                CaptureAngleDemoCard(demo: demo, compact: true),
              ],
              const SizedBox(height: 16),
              OutlinedButton.icon(
                onPressed: roleUploading
                    ? null
                    : () {
                        Navigator.of(context).pop();
                        onSelectRoleImage(role.id);
                      },
                icon: const Icon(Icons.photo_library_outlined),
                label: const Text('Choose image'),
              ),
              const SizedBox(height: 10),
              OutlinedButton.icon(
                onPressed: roleUploading
                    ? null
                    : () {
                        Navigator.of(context).pop();
                        onCaptureRole(role.id);
                      },
                icon: const Icon(Icons.photo_camera_outlined),
                label: const Text('Take photo'),
              ),
              if (pendingDraft != null) ...[
                const SizedBox(height: 10),
                FilledButton.icon(
                  onPressed: roleUploading
                      ? null
                      : () {
                          Navigator.of(context).pop();
                          onUploadRole(role.id);
                        },
                  icon: const Icon(Icons.cloud_upload_outlined),
                  label: const Text('Upload'),
                ),
                const SizedBox(height: 10),
                TextButton.icon(
                  onPressed: roleUploading
                      ? null
                      : () {
                          Navigator.of(context).pop();
                          onDiscardDraft(role.id);
                        },
                  icon: const Icon(Icons.delete_outline),
                  label: const Text('Discard capture'),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  void _showRoleImageSourceSheet(
    BuildContext context, {
    required GuidedCaptureRoleInstruction role,
  }) {
    final demo = captureAngleDemoForRole(role.id);
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: _panel,
      isScrollControlled: true,
      builder: (context) => SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(18),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                _roleShortLabel(role.id),
                style: const TextStyle(
                  color: _ink,
                  fontSize: 18,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 6),
              const Text(
                'Choose an image from your device or take a new photo.',
                style: TextStyle(color: _muted),
              ),
              if (demo != null) ...[
                const SizedBox(height: 12),
                CaptureAngleDemoCard(demo: demo, compact: true),
              ],
              const SizedBox(height: 16),
              OutlinedButton.icon(
                onPressed: () {
                  Navigator.of(context).pop();
                  onSelectRoleImage(role.id);
                },
                icon: const Icon(Icons.photo_library_outlined),
                label: const Text('Choose image'),
              ),
              const SizedBox(height: 10),
              FilledButton.icon(
                onPressed: () {
                  Navigator.of(context).pop();
                  onCaptureRole(role.id);
                },
                icon: const Icon(Icons.photo_camera_outlined),
                label: const Text('Take photo'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RoomPositionTile extends StatelessWidget {
  const _RoomPositionTile();

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.03),
        border: Border.all(color: _borderStrong),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Padding(
        padding: const EdgeInsets.all(8),
        child: CustomPaint(
          painter: _RoomPlanIconPainter(),
          child: const SizedBox.expand(),
        ),
      ),
    );
  }
}

enum _SourceImageSlotStatus { empty, captured, uploaded }

class _SourceImageRoleSlot extends StatelessWidget {
  const _SourceImageRoleSlot({
    required this.role,
    required this.status,
    required this.uploading,
    required this.onPressed,
    this.errorMessage,
    this.compact = false,
  });

  final GuidedCaptureRoleInstruction role;
  final _SourceImageSlotStatus status;
  final bool uploading;
  final VoidCallback onPressed;
  final String? errorMessage;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final label = _roleShortLabel(role.id);
    final hasError = errorMessage != null && status == _SourceImageSlotStatus.captured;
    final done = status != _SourceImageSlotStatus.empty;
    final color = hasError
        ? _danger
        : switch (status) {
            _SourceImageSlotStatus.uploaded => _success,
            _SourceImageSlotStatus.captured => _primary,
            _SourceImageSlotStatus.empty => _muted,
          };
    final icon = hasError
        ? Icons.error_outline
        : switch (status) {
            _SourceImageSlotStatus.uploaded => Icons.cloud_done_outlined,
            _SourceImageSlotStatus.captured => Icons.photo_camera_outlined,
            _SourceImageSlotStatus.empty => Icons.add_a_photo_outlined,
          };
    final stateLabel = hasError
        ? 'Upload failed'
        : switch (status) {
            _SourceImageSlotStatus.uploaded => 'Uploaded',
            _SourceImageSlotStatus.captured => 'Pending upload',
            _SourceImageSlotStatus.empty => 'Needs photo',
          };
    final demo = captureAngleDemoForRole(role.id);
    return Semantics(
      button: true,
      label: '$label source image $stateLabel',
      child: InkWell(
        onTap: onPressed,
        borderRadius: BorderRadius.circular(12),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (status == _SourceImageSlotStatus.empty && demo != null)
                Opacity(
                  opacity: 0.26,
                  child: Image.asset(
                    demo.assetPath,
                    fit: BoxFit.cover,
                    errorBuilder: (_, _, _) => const SizedBox.shrink(),
                  ),
                ),
              DecoratedBox(
                decoration: BoxDecoration(
                  color: done
                      ? color.withValues(alpha: 0.08)
                      : Colors.black.withValues(alpha: 0.45),
                  border: Border.all(
                    color: done ? color.withValues(alpha: 0.62) : _borderStrong,
                  ),
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
              Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (uploading)
                      SizedBox(
                        width: compact ? 22 : 26,
                        height: compact ? 22 : 26,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: color,
                        ),
                      )
                    else
                      Icon(
                        icon,
                        color: color,
                        size: done ? (compact ? 28 : 32) : (compact ? 22 : 24),
                      ),
                    if (status != _SourceImageSlotStatus.uploaded) ...[
                      const SizedBox(height: 6),
                      Text(
                        compact && status == _SourceImageSlotStatus.empty
                            ? 'Add'
                            : stateLabel,
                        style: TextStyle(
                          color: color,
                          fontSize: 10.5,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              Positioned(
                left: 6,
                right: 6,
                bottom: 5,
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 10.5,
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RoomPlanIconPainter extends CustomPainter {
  const _RoomPlanIconPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final width = math.min(size.width, size.height) * 0.72;
    final origin = Offset((size.width - width) / 2, (size.height - width) / 2);
    final room = Rect.fromLTWH(origin.dx, origin.dy, width, width * 0.82);
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2
      ..color = Colors.white.withValues(alpha: 0.74);
    canvas.drawRRect(
      RRect.fromRectAndRadius(room, const Radius.circular(3)),
      paint,
    );
    final inset = width * 0.18;
    canvas.drawRect(
      Rect.fromLTWH(
        room.left + inset,
        room.top + inset,
        width * 0.36,
        width * 0.36,
      ),
      paint,
    );
    final accent = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round
      ..color = _primary;
    canvas.drawLine(
      Offset(room.center.dx - width * 0.16, room.top - 1),
      Offset(room.center.dx + width * 0.16, room.top - 1),
      accent,
    );
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

class _ReconstructionDesktopHandoffCard extends StatelessWidget {
  const _ReconstructionDesktopHandoffCard({required this.projectId});

  final String projectId;

  @override
  Widget build(BuildContext context) {
    final link = _desktopEditorLink(projectId);
    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _IconTile(icon: Icons.desktop_windows_outlined),
              SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Run reconstruction on desktop web',
                      style: TextStyle(
                        color: _ink,
                        fontWeight: FontWeight.w900,
                      ),
                    ),
                    SizedBox(height: 4),
                    Text(
                      'Mobile supports status checks and 2D layout viewing only. Open the web app on a computer to run reconstruction and calibration.',
                      style: TextStyle(color: _muted, height: 1.45),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          SelectableText(link, style: const TextStyle(color: _dim)),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () => unawaited(_copyProjectLink(context, link)),
            icon: const Icon(Icons.copy),
            label: const Text('Copy web link'),
          ),
        ],
      ),
    );
  }
}

class _DesktopConnectCard extends StatelessWidget {
  const _DesktopConnectCard({required this.projectId});

  final String projectId;

  @override
  Widget build(BuildContext context) {
    final link = _desktopEditorLink(projectId);
    final path = _desktopEditorPath(projectId);
    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _IconTile(icon: Icons.computer_outlined),
              SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Continue editing on computer',
                      style: TextStyle(
                        color: _ink,
                        fontWeight: FontWeight.w900,
                      ),
                    ),
                    SizedBox(height: 4),
                    Text(
                      'Mobile is view-only. Open this link in a desktop browser with the same account to calibrate reconstruction and edit the layout.',
                      style: TextStyle(color: _muted, height: 1.45),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          SelectableText(link, style: const TextStyle(color: _ink)),
          if (link != path) ...[
            const SizedBox(height: 5),
            SelectableText(path, style: const TextStyle(color: _dim)),
          ],
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () => unawaited(_copyProjectLink(context, link)),
            icon: const Icon(Icons.copy),
            label: const Text('Copy desktop link'),
          ),
        ],
      ),
    );
  }
}

class _DesktopHandoffCard extends StatelessWidget {
  const _DesktopHandoffCard({required this.projectId});

  final String projectId;

  @override
  Widget build(BuildContext context) {
    return _Panel(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const _IconTile(icon: Icons.desktop_windows_outlined),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Precision editing on desktop',
                  style: TextStyle(color: _ink, fontWeight: FontWeight.w900),
                ),
                const SizedBox(height: 4),
                Text(
                  'Continue wall calibration, furniture editing, and floor plan updates at /projects/$projectId/editor on desktop web.',
                  style: const TextStyle(color: _muted, height: 1.45),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ProjectPreviewCard extends StatelessWidget {
  const _ProjectPreviewCard({
    required this.project,
    required this.onOpen,
    required this.onMenu,
  });

  final RoomProject project;
  final VoidCallback onOpen;
  final VoidCallback onMenu;

  @override
  Widget build(BuildContext context) {
    final status = project.currentReconstructionStatus;
    final editReady =
        project.latestFloorPlanId != null ||
        const {'created', 'succeeded'}.contains(status);
    final processing = const {
      'created',
      'uploading',
      'processing',
      'retrying',
    }.contains(status);
    final badgeColor = editReady
        ? _success
        : processing
        ? _primary
        : _warning;
    final badgeLabel = editReady
        ? '2D view ready'
        : processing
        ? 'Reconstructing'
        : 'Enter sources';

    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: InkWell(
        onTap: onOpen,
        borderRadius: BorderRadius.circular(16),
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: _panel,
            border: Border.all(color: _border),
            borderRadius: BorderRadius.circular(16),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ClipRRect(
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(16),
                ),
                child: AspectRatio(
                  aspectRatio: 16 / 10,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      if (!editReady && !processing)
                        const DecoratedBox(
                          decoration: BoxDecoration(color: Color(0xFF0C0D10)),
                          child: Icon(
                            Icons.add_a_photo_outlined,
                            color: _dim,
                            size: 34,
                          ),
                        )
                      else
                        Image.asset(
                          'assets/design/room.png',
                          fit: BoxFit.cover,
                          color: Colors.black.withValues(
                            alpha: processing ? 0.42 : 0.12,
                          ),
                          colorBlendMode: BlendMode.darken,
                        ),
                      Positioned(
                        left: 10,
                        top: 10,
                        child: _GlassPill(
                          icon: Icons.circle,
                          label: badgeLabel,
                          compact: true,
                          color: badgeColor,
                        ),
                      ),
                      if (processing)
                        const Positioned(
                          left: 0,
                          right: 0,
                          bottom: 0,
                          child: LinearProgressIndicator(value: 0.62),
                        ),
                    ],
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 8, 14),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Padding(
                        padding: const EdgeInsets.only(top: 3),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              project.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                color: _ink,
                                fontWeight: FontWeight.w900,
                                fontSize: 16,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              project.description ?? 'Project ${project.id}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                color: _dim,
                                fontSize: 12.5,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    IconButton(
                      tooltip: '${project.name} menu',
                      onPressed: onMenu,
                      icon: const Icon(Icons.more_horiz),
                      color: _muted,
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ProjectFilterChips extends StatelessWidget {
  const _ProjectFilterChips();

  @override
  Widget build(BuildContext context) {
    return const SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          _FilterChip(label: 'All', selected: true),
          _FilterChip(label: 'In progress'),
          _FilterChip(label: 'Complete'),
          _FilterChip(label: 'Needs photos'),
        ],
      ),
    );
  }
}

class _FilterChip extends StatelessWidget {
  const _FilterChip({required this.label, this.selected = false});

  final String label;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: selected ? Colors.white.withValues(alpha: 0.1) : _panel,
          border: Border.all(color: selected ? _borderStrong : _border),
          borderRadius: BorderRadius.circular(999),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          child: Text(
            label,
            style: TextStyle(
              color: selected ? _ink : _muted,
              fontSize: 13,
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
      ),
    );
  }
}

class _EmptyProjectCard extends StatelessWidget {
  const _EmptyProjectCard({required this.onCreateProject});

  final VoidCallback onCreateProject;

  @override
  Widget build(BuildContext context) {
    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const _IconTile(icon: Icons.add_a_photo_outlined),
          const SizedBox(height: 12),
          const Text(
            'No projects yet',
            style: TextStyle(color: _ink, fontWeight: FontWeight.w900),
          ),
          const SizedBox(height: 6),
          const Text(
            'Create a room project on mobile and start guided capture.',
            style: TextStyle(color: _muted, height: 1.4),
          ),
          const SizedBox(height: 14),
          FilledButton.icon(
            onPressed: onCreateProject,
            icon: const Icon(Icons.add),
            label: const Text('Create project'),
          ),
        ],
      ),
    );
  }
}

class _LoadingPanel extends StatelessWidget {
  const _LoadingPanel({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return _Panel(
      child: Row(
        children: [
          const SizedBox(
            width: 22,
            height: 22,
            child: CircularProgressIndicator(strokeWidth: 2),
          ),
          const SizedBox(width: 14),
          Text(label, style: const TextStyle(color: _muted)),
        ],
      ),
    );
  }
}

class _NoticeCard extends StatelessWidget {
  const _NoticeCard({
    required this.tone,
    required this.title,
    required this.body,
    this.action,
  });

  final Color tone;
  final String title;
  final String body;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: tone.withValues(alpha: 0.1),
        border: Border.all(color: tone.withValues(alpha: 0.34)),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(Icons.info_outline, color: tone, size: 20),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: TextStyle(
                          color: tone,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(body, style: const TextStyle(color: _muted)),
                    ],
                  ),
                ),
              ],
            ),
            if (action != null) ...[const SizedBox(height: 12), action!],
          ],
        ),
      ),
    );
  }
}

class _Panel extends StatelessWidget {
  const _Panel({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: _panel,
        border: Border.all(color: _border),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Padding(padding: const EdgeInsets.all(16), child: child),
    );
  }
}

class _MobileTopBar extends StatelessWidget implements PreferredSizeWidget {
  const _MobileTopBar({
    required this.title,
    required this.leading,
    required this.actions,
    this.workflow,
  });

  final Widget title;
  final Widget leading;
  final List<Widget> actions;
  final _MobileWorkflowState? workflow;

  @override
  Size get preferredSize => Size.fromHeight(workflow == null ? 64 : 96);

  @override
  Widget build(BuildContext context) {
    return AppBar(
      title: title,
      bottom: workflow == null
          ? null
          : PreferredSize(
              preferredSize: const Size.fromHeight(32),
              child: _WorkflowTitleProgress(state: workflow!),
            ),
      leadingWidth: 54,
      leading: Padding(
        padding: const EdgeInsets.only(left: 12),
        child: Center(child: leading),
      ),
      actions: [
        for (final action in actions)
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: Center(child: action),
          ),
      ],
    );
  }
}

class _RoundIconButton extends StatelessWidget {
  const _RoundIconButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: tooltip,
      onPressed: onPressed,
      style: IconButton.styleFrom(
        backgroundColor: Colors.white.withValues(alpha: 0.06),
        side: const BorderSide(color: _border),
      ),
      icon: Icon(icon),
    );
  }
}

class _GlassIconButton extends StatelessWidget {
  const _GlassIconButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: tooltip,
      onPressed: onPressed,
      color: Colors.white,
      style: IconButton.styleFrom(
        backgroundColor: Colors.black.withValues(alpha: 0.45),
        side: BorderSide(color: Colors.white.withValues(alpha: 0.14)),
      ),
      icon: Icon(icon),
    );
  }
}

class _GlassPill extends StatelessWidget {
  const _GlassPill({
    required this.icon,
    required this.label,
    this.compact = false,
    this.color = Colors.white,
  });

  final IconData icon;
  final String label;
  final bool compact;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.48),
        border: Border.all(color: Colors.white.withValues(alpha: 0.16)),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Padding(
        padding: EdgeInsets.symmetric(
          horizontal: compact ? 10 : 13,
          vertical: compact ? 6 : 9,
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, color: color, size: compact ? 11 : 15),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(
                color: color == Colors.white ? Colors.white : _ink,
                fontSize: compact ? 11 : 12.5,
                fontWeight: FontWeight.w900,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _HandoffNote extends StatelessWidget {
  const _HandoffNote({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.05),
        border: Border.all(color: _border),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 12),
        child: Row(
          children: [
            Icon(icon, color: _primary, size: 17),
            const SizedBox(width: 9),
            Expanded(
              child: Text(
                text,
                style: const TextStyle(
                  color: _muted,
                  fontSize: 12.5,
                  fontWeight: FontWeight.w700,
                  height: 1.4,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Eyebrow extends StatelessWidget {
  const _Eyebrow(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      style: const TextStyle(
        color: _dim,
        fontSize: 11,
        fontWeight: FontWeight.w900,
        letterSpacing: 0,
      ),
    );
  }
}

class _Avatar extends StatelessWidget {
  const _Avatar({required this.session});

  final AuthSession session;

  @override
  Widget build(BuildContext context) {
    final label = (session.displayName ?? session.email ?? 'RF')
        .trim()
        .split(RegExp(r'\s+'))
        .where((part) => part.isNotEmpty)
        .map((part) => part.characters.first)
        .take(2)
        .join()
        .toUpperCase();
    return DecoratedBox(
      decoration: const BoxDecoration(
        shape: BoxShape.circle,
        gradient: LinearGradient(colors: [_primary, _success]),
      ),
      child: SizedBox(
        width: 34,
        height: 34,
        child: Center(
          child: Text(
            label.isEmpty ? 'RF' : label,
            style: const TextStyle(
              color: Colors.white,
              fontSize: 12,
              fontWeight: FontWeight.w900,
            ),
          ),
        ),
      ),
    );
  }
}

class _MobileBrand extends StatelessWidget {
  const _MobileBrand();

  @override
  Widget build(BuildContext context) {
    return const Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(colors: [_primary, _success]),
            borderRadius: BorderRadius.all(Radius.circular(6)),
          ),
          child: SizedBox(width: 18, height: 18),
        ),
        SizedBox(width: 9),
        Text(
          'RoomForge',
          style: TextStyle(
            color: _ink,
            fontWeight: FontWeight.w900,
            letterSpacing: 0,
          ),
        ),
      ],
    );
  }
}

class _MobileBackdrop extends StatelessWidget {
  const _MobileBackdrop({
    required this.child,
    this.opacity = 0.12,
    this.blur = false,
  });

  final Widget child;
  final double opacity;
  final bool blur;

  @override
  Widget build(BuildContext context) {
    final image = Image.asset(
      'assets/design/room.png',
      fit: BoxFit.cover,
      opacity: AlwaysStoppedAnimation(opacity),
    );

    return DecoratedBox(
      decoration: const BoxDecoration(color: _paper),
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (blur)
            ImageFiltered(
              imageFilter: ui.ImageFilter.blur(sigmaX: 3, sigmaY: 3),
              child: image,
            )
          else
            image,
          DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  _paper.withValues(alpha: blur ? 0.46 : 0.78),
                  _paper.withValues(alpha: blur ? 0.18 : 0.88),
                  _paper,
                ],
              ),
            ),
          ),
          child,
        ],
      ),
    );
  }
}

class _NativeCaptureLayout extends StatelessWidget {
  const _NativeCaptureLayout({
    required this.leftRail,
    required this.preview,
    required this.rightRail,
  });

  final Widget leftRail;
  final Widget preview;
  final Widget rightRail;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 640;
        final minLeftWidth = compact ? 58.0 : 72.0;
        final minRightWidth = compact ? 96.0 : 108.0;
        final targetLeftWidth = compact ? 72.0 : 84.0;
        final targetRightWidth = compact ? 112.0 : 128.0;
        final availablePreviewWidth = math.max(
          0.0,
          constraints.maxWidth - minLeftWidth - minRightWidth,
        );
        final desiredPreviewWidth = constraints.maxHeight * _captureAspectRatio;
        final previewWidth = math.min(
          desiredPreviewWidth,
          availablePreviewWidth,
        );
        final previewHeight = previewWidth / _captureAspectRatio;
        final sideWidth = math.max(0.0, constraints.maxWidth - previewWidth);
        final sideRatio =
            targetLeftWidth / (targetLeftWidth + targetRightWidth);
        var leftWidth = sideWidth * sideRatio;
        var rightWidth = sideWidth - leftWidth;
        if (leftWidth < minLeftWidth) {
          leftWidth = minLeftWidth;
          rightWidth = math.max(0.0, sideWidth - leftWidth);
        }
        if (rightWidth < minRightWidth) {
          rightWidth = minRightWidth;
          leftWidth = math.max(0.0, sideWidth - rightWidth);
        }

        return Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(width: leftWidth, child: leftRail),
            SizedBox(
              width: previewWidth,
              child: Center(
                child: SizedBox(
                  width: previewWidth,
                  height: previewHeight,
                  child: preview,
                ),
              ),
            ),
            SizedBox(width: rightWidth, child: rightRail),
          ],
        );
      },
    );
  }
}

class _CaptureLeftRail extends StatelessWidget {
  const _CaptureLeftRail({
    required this.hasUpload,
    required this.currentRoleId,
    required this.captureMode,
    required this.onToggleMode,
    required this.onClose,
    required this.onExample,
    required this.onGallery,
  });

  final bool hasUpload;
  final String? currentRoleId;
  final WalkthroughCaptureMode captureMode;
  final VoidCallback? onToggleMode;
  final VoidCallback onClose;
  final VoidCallback? onExample;
  final VoidCallback? onGallery;

  @override
  Widget build(BuildContext context) {
    final demo = captureAngleDemoForRole(currentRoleId);
    final isVideo = captureMode == WalkthroughCaptureMode.videoWalkthrough;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.24),
        border: Border(
          right: BorderSide(color: Colors.white.withValues(alpha: 0.06)),
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
        child: Column(
          children: [
            _GlassIconButton(
              tooltip: 'Close',
              icon: Icons.close,
              onPressed: onClose,
            ),
            const SizedBox(height: 10),
            _GlassIconButton(
              tooltip: isVideo ? 'Switch to 9-angle photos' : '3D Video Walkthrough',
              icon: isVideo ? Icons.photo_camera_outlined : Icons.videocam_outlined,
              onPressed: onToggleMode,
            ),
            const Spacer(),
            if (demo != null && onExample != null) ...[
              _CaptureExampleButton(demo: demo, onPressed: onExample!),
              const SizedBox(height: 10),
            ],
            _RecentCaptureThumb(hasUpload: hasUpload, onPressed: onGallery),
          ],
        ),
      ),
    );
  }
}

class _CaptureExampleButton extends StatelessWidget {
  const _CaptureExampleButton({required this.demo, required this.onPressed});

  final CaptureAngleDemo demo;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: 'Example shot for ${demo.title}',
      child: InkWell(
        onTap: onPressed,
        borderRadius: BorderRadius.circular(8),
        child: SizedBox(
          width: 56,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: Colors.black.withValues(alpha: 0.56),
              border: Border.all(color: _primary.withValues(alpha: 0.55)),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Padding(
              padding: const EdgeInsets.all(3),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(5),
                    child: AspectRatio(
                      aspectRatio: 16 / 9,
                      child: Image.asset(
                        demo.assetPath,
                        fit: BoxFit.cover,
                        errorBuilder: (_, _, _) => const ColoredBox(
                          color: Color(0xFF151719),
                          child: Icon(
                            Icons.image_outlined,
                            color: _primary,
                            size: 16,
                          ),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 3),
                  const Text(
                    'Example',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: _ink,
                      fontSize: 9.5,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _CaptureRightRail extends StatelessWidget {
  const _CaptureRightRail({
    required this.progress,
    required this.busy,
    required this.uploadedRoleIds,
    required this.currentRoleId,
    required this.onShutter,
    required this.onDone,
  });

  final double progress;
  final bool busy;
  final Set<String> uploadedRoleIds;
  final String? currentRoleId;
  final VoidCallback? onShutter;
  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.34),
        border: Border(
          left: BorderSide(color: Colors.white.withValues(alpha: 0.08)),
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
        child: Column(
          children: [
            _CaptureMiniMap(
              uploadedRoleIds: uploadedRoleIds,
              currentRoleId: currentRoleId,
            ),
            const Spacer(),
            _ShutterButton(
              busy: busy,
              progress: progress,
              onPressed: onShutter,
            ),
            const Spacer(),
            _DoneCaptureButton(onPressed: onDone),
          ],
        ),
      ),
    );
  }
}

class _CapturePreviewPane extends StatelessWidget {
  const _CapturePreviewPane({
    required this.controller,
    required this.initialization,
    required this.cameraStatus,
    required this.projectName,
    required this.instruction,
    required this.busy,
    required this.onRetry,
    this.walkthroughOverlay,
  });

  final camera.CameraController? controller;
  final Future<void>? initialization;
  final String? cameraStatus;
  final String projectName;
  final String instruction;
  final bool busy;
  final VoidCallback onRetry;
  final Widget? walkthroughOverlay;

  @override
  Widget build(BuildContext context) {
    return ClipRect(
      child: Stack(
        fit: StackFit.expand,
        children: [
          Positioned.fill(
            child: _InAppCameraPreview(
              controller: controller,
              initialization: initialization,
              status: cameraStatus,
              onRetry: onRetry,
            ),
          ),
          const Positioned.fill(child: _CaptureScrim()),
          Positioned.fill(
            child: CustomPaint(painter: _CaptureOverlayPainter()),
          ),
          Positioned(
            top: 10,
            left: 18,
            right: 18,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  projectName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: Colors.white,
                    fontWeight: FontWeight.w900,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  'Left landscape mode · 16:9 · $_captureResolutionLabel target',
                  style: const TextStyle(
                    color: _muted,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
          ),
          Positioned(
            left: 18,
            right: 18,
            bottom: 12,
            child: walkthroughOverlay ?? _CaptureCoach(busy: busy, text: instruction),
          ),
        ],
      ),
    );
  }
}

class _InAppCameraPreview extends StatelessWidget {
  const _InAppCameraPreview({
    required this.controller,
    required this.initialization,
    required this.status,
    required this.onRetry,
  });

  final camera.CameraController? controller;
  final Future<void>? initialization;
  final String? status;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final activeController = controller;
    if (activeController != null && activeController.value.isInitialized) {
      final previewSize = activeController.value.previewSize;
      final width = previewSize == null
          ? 1920.0
          : math.max(previewSize.width, previewSize.height);
      final height = previewSize == null
          ? 1080.0
          : math.min(previewSize.width, previewSize.height);
      return ColoredBox(
        color: Colors.black,
        child: Center(
          child: FittedBox(
            fit: BoxFit.contain,
            child: SizedBox(
              width: width,
              height: height,
              child: camera.CameraPreview(activeController),
            ),
          ),
        ),
      );
    }

    return ColoredBox(
      color: Colors.black,
      child: FutureBuilder<void>(
        future: initialization,
        builder: (context, snapshot) {
          final waiting =
              snapshot.connectionState == ConnectionState.waiting &&
              status != null;
          return Stack(
            fit: StackFit.expand,
            children: [
              Image.asset(
                'assets/design/room.png',
                fit: BoxFit.cover,
                color: Colors.black.withValues(alpha: 0.58),
                colorBlendMode: BlendMode.darken,
              ),
              Center(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 28),
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: Colors.black.withValues(alpha: 0.46),
                      border: Border.all(
                        color: Colors.white.withValues(alpha: 0.16),
                      ),
                      borderRadius: BorderRadius.circular(18),
                    ),
                    child: Padding(
                      padding: const EdgeInsets.all(18),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            waiting
                                ? Icons.photo_camera_outlined
                                : Icons.photo_camera_outlined,
                            color: _primary,
                            size: 30,
                          ),
                          const SizedBox(height: 12),
                          Text(
                            status ?? 'Preparing camera preview.',
                            textAlign: TextAlign.center,
                            style: const TextStyle(
                              color: _ink,
                              fontSize: 13,
                              fontWeight: FontWeight.w800,
                              height: 1.35,
                            ),
                          ),
                          if (!waiting) ...[
                            const SizedBox(height: 12),
                            OutlinedButton.icon(
                              onPressed: onRetry,
                              icon: const Icon(Icons.refresh),
                              label: const Text('Retry'),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _CaptureScrim extends StatelessWidget {
  const _CaptureScrim();

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [
            Colors.black.withValues(alpha: 0.58),
            Colors.transparent,
            Colors.black.withValues(alpha: 0.78),
          ],
          stops: const [0, 0.48, 1],
        ),
      ),
    );
  }
}

class _CaptureOverlayPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final gridPaint = Paint()
      ..color = Colors.white.withValues(alpha: 0.14)
      ..strokeWidth = 1;
    for (final dx in [size.width / 3, size.width * 2 / 3]) {
      canvas.drawLine(Offset(dx, 0), Offset(dx, size.height), gridPaint);
    }
    for (final dy in [size.height / 3, size.height * 2 / 3]) {
      canvas.drawLine(Offset(0, dy), Offset(size.width, dy), gridPaint);
    }

    final center = Offset(size.width / 2, size.height / 2);

    final ringPaint = Paint()
      ..color = _success.withValues(alpha: 0.92)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.4;
    canvas.drawCircle(center, 37, ringPaint);
    canvas.drawCircle(center, 4, Paint()..color = _success);
    final levelPaint = Paint()
      ..color = _success.withValues(alpha: 0.85)
      ..strokeWidth = 2.4
      ..strokeCap = StrokeCap.round;
    canvas.drawLine(
      center.translate(-102, 0),
      center.translate(-56, 0),
      levelPaint,
    );
    canvas.drawLine(
      center.translate(56, 0),
      center.translate(102, 0),
      levelPaint,
    );
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

class _CaptureMiniMap extends StatelessWidget {
  const _CaptureMiniMap({
    required this.uploadedRoleIds,
    required this.currentRoleId,
  });

  final Set<String> uploadedRoleIds;
  final String? currentRoleId;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: 0.5),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(
              width: 64,
              height: 64,
              child: CustomPaint(
                painter: _MiniMapPainter(
                  uploadedRoleIds: uploadedRoleIds,
                  currentRoleId: currentRoleId,
                ),
              ),
            ),
            const SizedBox(height: 7),
            Text(
              '${uploadedRoleIds.length} / ${_requiredGuidedCaptureRoles.length} angles',
              style: const TextStyle(
                color: _ink,
                fontSize: 11,
                fontWeight: FontWeight.w900,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _MiniMapPainter extends CustomPainter {
  const _MiniMapPainter({
    required this.uploadedRoleIds,
    required this.currentRoleId,
  });

  final Set<String> uploadedRoleIds;
  final String? currentRoleId;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Rect.fromLTWH(4, 4, size.width - 8, size.height - 8);
    final line = Paint()
      ..color = Colors.white.withValues(alpha: 0.38)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5;
    canvas.drawRRect(
      RRect.fromRectAndRadius(rect, const Radius.circular(7)),
      line,
    );
    final positions = <String, Offset>{
      'front_wall': Offset(rect.center.dx, rect.top),
      'front_right_corner': Offset(rect.right, rect.top),
      'right_wall': Offset(rect.right, rect.center.dy),
      'back_right_corner': Offset(rect.right, rect.bottom),
      'back_wall': Offset(rect.center.dx, rect.bottom),
      'back_left_corner': Offset(rect.left, rect.bottom),
      'left_wall': Offset(rect.left, rect.center.dy),
      'front_left_corner': Offset(rect.left, rect.top),
    };
    for (final role in _requiredGuidedCaptureRoles) {
      final position = positions[role.id] ?? rect.center;
      final color = uploadedRoleIds.contains(role.id)
          ? Colors.white
          : role.id == currentRoleId
          ? _primary
          : Colors.white.withValues(alpha: 0.28);
      canvas.drawCircle(
        position,
        role.id == currentRoleId ? 5.8 : 4.6,
        Paint()..color = color,
      );
      if (role.id == currentRoleId) {
        canvas.drawCircle(
          position,
          9,
          Paint()
            ..color = _primary.withValues(alpha: 0.18)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 3,
        );
      }
    }
  }

  @override
  bool shouldRepaint(covariant _MiniMapPainter oldDelegate) {
    return uploadedRoleIds != oldDelegate.uploadedRoleIds ||
        currentRoleId != oldDelegate.currentRoleId;
  }
}

class _CaptureCoach extends StatelessWidget {
  const _CaptureCoach({required this.busy, required this.text});

  final bool busy;
  final String text;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: _success.withValues(alpha: 0.16),
        border: Border.all(color: _success.withValues(alpha: 0.4)),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (busy)
              const SizedBox(
                width: 12,
                height: 12,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            else
              const DecoratedBox(
                decoration: BoxDecoration(
                  color: _success,
                  shape: BoxShape.circle,
                ),
                child: SizedBox(width: 7, height: 7),
              ),
            const SizedBox(width: 8),
            Flexible(
              child: Text(
                text,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  color: Color(0xFFA8F0CF),
                  fontSize: 13,
                  fontWeight: FontWeight.w900,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RecentCaptureThumb extends StatelessWidget {
  const _RecentCaptureThumb({required this.hasUpload, required this.onPressed});

  final bool hasUpload;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: 'Choose existing photo',
      child: InkWell(
        onTap: onPressed,
        borderRadius: BorderRadius.circular(6),
        child: SizedBox(
          width: 52,
          height: 52,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: Colors.black.withValues(alpha: 0.4),
              border: Border.all(
                color: hasUpload
                    ? _success.withValues(alpha: 0.58)
                    : Colors.white.withValues(alpha: 0.2),
              ),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Stack(
              alignment: Alignment.center,
              children: [
                Icon(
                  Icons.photo_library_outlined,
                  color: onPressed == null ? _dim : _muted,
                  size: 27,
                ),
                if (hasUpload)
                  Positioned(
                    top: 7,
                    right: 7,
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        color: _success,
                        shape: BoxShape.circle,
                        border: Border.all(
                          color: Colors.black.withValues(alpha: 0.68),
                          width: 1.5,
                        ),
                      ),
                      child: const SizedBox(width: 9, height: 9),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _ShutterButton extends StatelessWidget {
  const _ShutterButton({
    required this.busy,
    required this.progress,
    required this.onPressed,
  });

  final bool busy;
  final double progress;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Capture',
      child: GestureDetector(
        onTap: busy ? null : onPressed,
        child: SizedBox(
          width: 82,
          height: 82,
          child: Stack(
            alignment: Alignment.center,
            children: [
              SizedBox(
                width: 82,
                height: 82,
                child: CircularProgressIndicator(
                  value: progress.clamp(0.0, 1.0),
                  strokeWidth: 4,
                  color: _primary,
                  backgroundColor: Colors.white.withValues(alpha: 0.26),
                ),
              ),
              DecoratedBox(
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.12),
                  shape: BoxShape.circle,
                  border: Border.all(color: Colors.white, width: 4),
                ),
                child: Padding(
                  padding: const EdgeInsets.all(10),
                  child: DecoratedBox(
                    decoration: const BoxDecoration(
                      color: Colors.white,
                      shape: BoxShape.circle,
                    ),
                    child: SizedBox(
                      width: 50,
                      height: 50,
                      child: busy
                          ? const Padding(
                              padding: EdgeInsets.all(14),
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : null,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DoneCaptureButton extends StatelessWidget {
  const _DoneCaptureButton({required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: 'Done',
      onPressed: onPressed,
      color: Colors.white,
      style: IconButton.styleFrom(
        fixedSize: const Size(52, 52),
        backgroundColor: Colors.black.withValues(alpha: 0.46),
        side: BorderSide(color: Colors.white.withValues(alpha: 0.18)),
      ),
      icon: const Icon(Icons.check),
    );
  }
}

class _UploadRing extends StatelessWidget {
  const _UploadRing({
    required this.value,
    required this.completed,
    required this.total,
  });

  final double value;
  final int completed;
  final int total;

  @override
  Widget build(BuildContext context) {
    final percent = (value * 100).round();
    return DecoratedBox(
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.035),
        border: Border.all(color: _borderStrong),
        borderRadius: BorderRadius.circular(12),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final side =
              math.min(constraints.maxWidth, constraints.maxHeight) * 0.56;
          return Padding(
            padding: const EdgeInsets.all(8),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                SizedBox(
                  width: side,
                  height: side,
                  child: Stack(
                    alignment: Alignment.center,
                    children: [
                      SizedBox(
                        width: side,
                        height: side,
                        child: CircularProgressIndicator(
                          value: value,
                          strokeWidth: 6,
                          color: _primary,
                          backgroundColor: Colors.white.withValues(alpha: 0.1),
                        ),
                      ),
                      Text(
                        '$percent%',
                        style: const TextStyle(
                          color: _ink,
                          fontSize: 18,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 9),
                Text(
                  completed >= total ? 'Uploads complete' : 'Upload status',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: _ink,
                    fontSize: 12,
                    fontWeight: FontWeight.w900,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  '$completed / $total',
                  style: const TextStyle(
                    color: _dim,
                    fontSize: 11,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _UploadStatusBoard extends StatelessWidget {
  const _UploadStatusBoard({
    required this.uploadedRoleIds,
    required this.value,
    required this.completed,
    required this.total,
  });

  final Set<String> uploadedRoleIds;
  final double value;
  final int completed;
  final int total;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Upload status',
          style: Theme.of(context).textTheme.titleMedium?.copyWith(
            color: _ink,
            fontWeight: FontWeight.w900,
          ),
        ),
        const SizedBox(height: 6),
        Text(
          '$completed of $total angles uploaded · ${total - completed} remaining',
          style: const TextStyle(color: _muted, fontSize: 12.5),
        ),
        const SizedBox(height: 12),
        GridView.builder(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 3,
            mainAxisSpacing: 8,
            crossAxisSpacing: 8,
          ),
          itemCount: 9,
          itemBuilder: (context, index) {
            final roleId = _sourceImageBoardRoleAt(index);
            if (roleId == null) {
              return _UploadRing(
                value: value,
                completed: completed,
                total: total,
              );
            }

            final role = _guidedCaptureRoleById(roleId)!;
            return _UploadRoleStatusSlot(
              role: role,
              uploaded: uploadedRoleIds.contains(role.id),
            );
          },
        ),
      ],
    );
  }
}

class _UploadRoleStatusSlot extends StatelessWidget {
  const _UploadRoleStatusSlot({required this.role, required this.uploaded});

  final GuidedCaptureRoleInstruction role;
  final bool uploaded;

  @override
  Widget build(BuildContext context) {
    final label = _roleShortLabel(role.id);
    return Semantics(
      label: '$label upload ${uploaded ? 'complete' : 'pending'}',
      child: ClipRRect(
        borderRadius: BorderRadius.circular(12),
        child: Stack(
          fit: StackFit.expand,
          children: [
            DecoratedBox(
              decoration: BoxDecoration(
                color: uploaded
                    ? _success.withValues(alpha: 0.08)
                    : Colors.white.withValues(alpha: 0.025),
                border: Border.all(
                  color: uploaded
                      ? _success.withValues(alpha: 0.62)
                      : _borderStrong,
                ),
                borderRadius: BorderRadius.circular(12),
              ),
            ),
            DecoratedBox(
              decoration: BoxDecoration(
                border: Border.all(
                  color: uploaded ? _success.withValues(alpha: 0.7) : _border,
                ),
                borderRadius: BorderRadius.circular(12),
              ),
            ),
            Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    uploaded ? Icons.check_circle : Icons.cloud_upload_outlined,
                    color: uploaded ? _success : _muted,
                    size: uploaded ? 32 : 24,
                  ),
                  if (!uploaded) ...[
                    const SizedBox(height: 6),
                    const Text(
                      'Pending',
                      style: TextStyle(
                        color: _dim,
                        fontSize: 10.5,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            Positioned(
              left: 6,
              right: 6,
              bottom: 5,
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 10.5,
                  fontWeight: FontWeight.w900,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _IconTile extends StatelessWidget {
  const _IconTile({required this.icon});

  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: _primary.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(12),
      ),
      child: SizedBox(
        width: 40,
        height: 40,
        child: Icon(icon, color: _primary, size: 20),
      ),
    );
  }
}

class _RouteErrorScreen extends StatelessWidget {
  const _RouteErrorScreen({required this.error});

  final Exception? error;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: _MobileBackdrop(
        child: SafeArea(
          child: ListView(
            padding: const EdgeInsets.all(18),
            children: [
              const _MobileBrand(),
              const SizedBox(height: 28),
              _NoticeCard(
                tone: _danger,
                title: 'Unable to open route',
                body: '${error ?? 'Undefined mobile route.'}',
              ),
              OutlinedButton.icon(
                onPressed: () => context.go('/projects'),
                icon: const Icon(Icons.dashboard_outlined),
                label: const Text('Go to projects'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

Set<String> _uploadedRoleIds(CaptureSessionSnapshot? snapshot) {
  return {
    for (final image in snapshot?.images ?? const <CaptureImage>[]) image.role,
  };
}

Set<String> _uploadedRequiredRoleIds(CaptureSessionSnapshot? snapshot) {
  return {
    for (final roleId in _uploadedRoleIds(snapshot))
      if (_requiredGuidedCaptureRoleIds.contains(roleId)) roleId,
  };
}

GuidedCaptureRoleInstruction? _guidedCaptureRoleById(String? roleId) {
  if (roleId == null || roleId.isEmpty) return null;
  for (final role in defaultGuidedCaptureRoles) {
    if (role.id == roleId) return role;
  }
  return null;
}

String? _normalizedCaptureRoleId(String? roleId) {
  return _guidedCaptureRoleById(roleId)?.id;
}

String? _sourceImageBoardRoleAt(int index) {
  return switch (index) {
    0 => 'front_left_corner',
    1 => 'front_wall',
    2 => 'front_right_corner',
    3 => 'left_wall',
    4 => null,
    5 => 'right_wall',
    6 => 'back_left_corner',
    7 => 'back_wall',
    8 => 'back_right_corner',
    _ => null,
  };
}

GuidedCaptureRoleInstruction? _nextRequiredRoleByIds(
  Set<String> uploadedRoleIds,
) {
  for (final role in defaultGuidedCaptureRoles) {
    if (role.required && !uploadedRoleIds.contains(role.id)) {
      return role;
    }
  }
  return null;
}

String _roleShortLabel(String role) {
  return switch (role) {
    'overview' => 'Overview',
    'front_wall' => 'Front',
    'front_right_corner' => 'Front right',
    'right_wall' => 'Right',
    'back_right_corner' => 'Back right',
    'back_wall' => 'Back',
    'back_left_corner' => 'Back left',
    'left_wall' => 'Left',
    'front_left_corner' => 'Front left',
    'extra' => 'Extra',
    _ => role,
  };
}

Future<({int width, int height})> _decodeImageSize(List<int> bytes) async {
  final codec = await ui.instantiateImageCodec(Uint8List.fromList(bytes));
  final frame = await codec.getNextFrame();
  final image = frame.image;
  try {
    return (width: image.width, height: image.height);
  } finally {
    image.dispose();
  }
}

Future<_PendingCaptureDraft> _pendingDraftFromImage({
  required String roleId,
  required XFile image,
}) async {
  final bytes = await image.readAsBytes();
  final imageSize = await _decodeImageSize(bytes);
  return _PendingCaptureDraft(
    roleId: roleId,
    filename: image.name,
    contentType: _imageContentType(image),
    bytes: bytes,
    widthPx: imageSize.width,
    heightPx: imageSize.height,
    createdAt: DateTime.now().toUtc(),
  );
}

String _imageContentType(XFile file) {
  final mimeType = file.mimeType?.trim().toLowerCase();
  if (mimeType == 'image/jpeg' || mimeType == 'image/jpg') {
    return 'image/jpeg';
  }
  if (mimeType == 'image/png' || mimeType == 'image/x-png') {
    return 'image/png';
  }
  if (mimeType == 'image/webp') {
    return 'image/webp';
  }

  final name = file.name.toLowerCase();
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

String _friendlyUploadError(Object error) {
  if (error is ProjectApiException) {
    return error.message;
  }
  return error.toString();
}

String _captureFilename(String role, String originalName) {
  final extension = _extensionForName(originalName);
  final timestamp = DateTime.now().toUtc().millisecondsSinceEpoch;
  return '${role}_$timestamp$extension';
}

String _cameraErrorMessage(camera.CameraException error) {
  return switch (error.code) {
    'CameraAccessDenied' ||
    'CameraAccessDeniedWithoutPrompt' ||
    'CameraAccessRestricted' =>
      'Camera permission is required. Allow camera access for RoomForge in system settings.',
    _ =>
      'Unable to start camera'
          '${error.description == null ? '' : ': ${error.description}'}',
  };
}

String _extensionForName(String name) {
  final lower = name.toLowerCase();
  if (lower.endsWith('.png')) return '.png';
  if (lower.endsWith('.webp')) return '.webp';
  if (lower.endsWith('.jpeg')) return '.jpeg';
  return '.jpg';
}

int _captureOrderForRole(String role) {
  const order = {
    'overview': 0,
    'front_wall': 1,
    'front_right_corner': 2,
    'right_wall': 3,
    'back_right_corner': 4,
    'back_wall': 5,
    'back_left_corner': 6,
    'left_wall': 7,
    'front_left_corner': 8,
    'extra': 9,
  };
  return order[role] ?? 99;
}

String _desktopEditorPath(String projectId) {
  return '/projects/${Uri.encodeComponent(projectId)}/editor';
}

String _desktopEditorLink(String projectId) {
  final path = _desktopEditorPath(projectId);
  final base = Uri.base;
  if ((base.scheme == 'http' || base.scheme == 'https') &&
      base.host.isNotEmpty) {
    return Uri(
      scheme: base.scheme,
      host: base.host,
      port: base.hasPort ? base.port : null,
      path: path,
    ).toString();
  }
  return path;
}

Future<void> _copyProjectLink(BuildContext context, String link) async {
  await Clipboard.setData(ClipboardData(text: link));
  if (!context.mounted) return;
  ScaffoldMessenger.of(
    context,
  ).showSnackBar(const SnackBar(content: Text('Desktop link copied.')));
}

void _showProjectActionsSheet(
  BuildContext context, {
  required RoomProject project,
  required VoidCallback onRename,
  required VoidCallback onDelete,
  VoidCallback? onDesktopLink,
}) {
  showModalBottomSheet<void>(
    context: context,
    backgroundColor: _panel,
    builder: (context) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              project.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                color: _ink,
                fontSize: 18,
                fontWeight: FontWeight.w900,
              ),
            ),
            const SizedBox(height: 14),
            OutlinedButton.icon(
              onPressed: () {
                Navigator.of(context).pop();
                onRename();
              },
              icon: const Icon(Icons.drive_file_rename_outline),
              label: const Text('Rename'),
            ),
            if (onDesktopLink != null) ...[
              const SizedBox(height: 10),
              OutlinedButton.icon(
                onPressed: () {
                  Navigator.of(context).pop();
                  onDesktopLink();
                },
                icon: const Icon(Icons.desktop_windows_outlined),
                label: const Text('Copy desktop link'),
              ),
            ],
            const SizedBox(height: 10),
            TextButton.icon(
              onPressed: () {
                Navigator.of(context).pop();
                onDelete();
              },
              icon: const Icon(Icons.delete_outline),
              label: const Text('Delete'),
              style: TextButton.styleFrom(foregroundColor: _danger),
            ),
          ],
        ),
      ),
    ),
  );
}

Future<String?> _showProjectNameDialog(
  BuildContext context, {
  required String title,
  required String initialName,
  required String actionLabel,
}) {
  return showDialog<String>(
    context: context,
    builder: (context) => _ProjectNameDialog(
      title: title,
      initialName: initialName,
      actionLabel: actionLabel,
    ),
  );
}

class _ProjectNameDialog extends StatefulWidget {
  const _ProjectNameDialog({
    required this.title,
    required this.initialName,
    required this.actionLabel,
  });

  final String title;
  final String initialName;
  final String actionLabel;

  @override
  State<_ProjectNameDialog> createState() => _ProjectNameDialogState();
}

class _ProjectNameDialogState extends State<_ProjectNameDialog> {
  late final TextEditingController _controller;

  @override
  void initState() {
    super.initState();
    _controller = TextEditingController(text: widget.initialName);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    final trimmed = _controller.text.trim();
    if (trimmed.isNotEmpty) Navigator.of(context).pop(trimmed);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: _panel,
      title: Text(widget.title, style: const TextStyle(color: _ink)),
      content: TextField(
        controller: _controller,
        autofocus: true,
        maxLength: 80,
        style: const TextStyle(color: _ink),
        decoration: const InputDecoration(
          labelText: 'Project name',
          counterStyle: TextStyle(color: _dim),
        ),
        textInputAction: TextInputAction.done,
        onSubmitted: (_) => _submit(),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(onPressed: _submit, child: Text(widget.actionLabel)),
      ],
    );
  }
}

Future<bool?> _confirmProjectDelete(BuildContext context, RoomProject project) {
  return showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      backgroundColor: _panel,
      title: const Text('Delete project', style: TextStyle(color: _ink)),
      content: Text(
        'Delete project ${project.name}? This action cannot be undone.',
        style: const TextStyle(color: _muted, height: 1.45),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: const Text('Cancel'),
        ),
        FilledButton.icon(
          onPressed: () => Navigator.of(context).pop(true),
          icon: const Icon(Icons.delete_outline),
          label: const Text('Delete'),
          style: FilledButton.styleFrom(
            backgroundColor: _danger,
            foregroundColor: _paper,
          ),
        ),
      ],
    ),
  );
}
