# RoomForge Shared Packages

This directory holds shared schemas and token exports consumed by the Flutter app, Three.js editor, React web host, and FastAPI/GPU services.

Current shared source:

- `design-tokens.json`: candidate, confirmed, selected, warning, error, measurement, save, and admin status tokens.
- `spatialContracts.ts`: canonical reconstruction statuses, `ReconstructionMode` (`box_cad | splat_immersive | hybrid_overlay`), `SplatCalibrationTransform`, `SegmentedSplatObject`, `SplatScenePayload`, strict `camelCase` bridge payload validation, and `snake_case` <-> `camelCase` Firestore/FastAPI mappers.
