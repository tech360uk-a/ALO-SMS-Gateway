package com.example.ui.theme

import androidx.compose.ui.graphics.Color

// Official ALO Labs Universal Brand Identity & Design System Tokens (v1.0.0)
// Tagline: Intelligence. Engineered. | https://alolabs.net | https://ai.alolabs.net
// Synced with packages/alo-design-system/themes/compose/AloDesignTokens.kt
val AloOrange = Color(0xFFF4510B)
val AloOrangeAccessibleLight = Color(0xFFC23D05)
val AloOrangeAccessibleDark = Color(0xFFFF7A3D)
val AloBlue = Color(0xFF1454B8)
val AloBlueHover = Color(0xFF0F4191)
val AloBlueAccessibleDark = Color(0xFF5B9BFF)
val AloNavy = Color(0xFF101D50)
val AloWhite = Color(0xFFFFFFFF)

// Light Theme Surfaces & Text
val AloBgLight = Color(0xFFF6F8FC)
val AloSurfaceLight = Color(0xFFFFFFFF)
val AloSurfaceElevatedLight = Color(0xFFEEF2F9)
val AloBorderLight = Color(0xFFE2E8F0)
val AloBorderStrongLight = Color(0xFFCBD5E1)
val AloTextLight = Color(0xFF101D50)
val AloTextBodyLight = Color(0xFF1E293B)
val AloMutedLight = Color(0xFF475569)

// Dark Theme Surfaces & Text
val AloBgDark = Color(0xFF0B1020)
val AloSurfaceDark = Color(0xFF111A33)
val AloSurfaceElevatedDark = Color(0xFF182447)
val AloBorderDark = Color(0xFF223057)
val AloBorderStrongDark = Color(0xFF33477D)
val AloTextDark = Color(0xFFF8FAFC)
val AloTextBodyDark = Color(0xFFE2E8F0)
val AloMutedDark = Color(0xFF94A3B8)

// Semantic Status Tokens
val AloSuccessLight = Color(0xFF047857)
val AloSuccessDark = Color(0xFF34D399)
val AloSuccessContainerDark = Color(0xFF0D2E2A)
val AloSuccessContainerLight = Color(0xFFECFDF5)

val AloWarningLight = Color(0xFFB45309)
val AloWarningDark = Color(0xFFFBBF24)
val AloWarningContainerDark = Color(0xFF33260F)
val AloWarningContainerLight = Color(0xFFFFFBEB)

val AloErrorLight = Color(0xFFB91C1C)
val AloErrorDark = Color(0xFFF87171)
val AloErrorContainerDark = Color(0xFF3B1822)
val AloErrorContainerLight = Color(0xFFFEF2F2)

val AloPrimaryContainerDark = Color(0xFF162B5C)
val AloPrimaryContainerLight = Color(0xFFEFF6FF)
val AloSecondaryDark = Color(0xFF1A2B66)
val AloAccentContainerDark = Color(0xFF3A1F18)
val AloAccentContainerLight = Color(0xFFFFF1EB)

// Compatibility aliases mapped to the official ALO Labs palette
// Preserves all existing screen references without breaking layout or logic.
val ObsidianBg = AloBgDark
val ObsidianSurface = AloSurfaceDark
val ObsidianSurfaceElevated = AloSurfaceElevatedDark
val ObsidianOutline = AloBorderDark

val AlabasterBg = AloBgLight
val AlabasterSurface = AloSurfaceLight
val AlabasterSurfaceElevated = AloSurfaceElevatedLight
val AlabasterOutline = AloBorderLight

val CyanElectric = AloBlueAccessibleDark
val CyanDeep = AloBlue
val CyanContainerDark = AloPrimaryContainerDark
val CyanContainerLight = AloPrimaryContainerLight

val EmeraldSignal = AloSuccessDark
val EmeraldDeep = AloSuccessLight
val EmeraldContainerDark = AloSuccessContainerDark

val AmberTelemetry = AloWarningDark
val AmberDeep = AloWarningLight
val AmberContainerDark = AloWarningContainerDark

val CoralAlert = AloErrorDark
val CoralDeep = AloErrorLight
val CoralContainerDark = AloErrorContainerDark

val TextPrimaryDark = AloTextDark
val TextSecondaryDark = AloMutedDark
val TextPrimaryLight = AloTextLight
val TextSecondaryLight = AloMutedLight
