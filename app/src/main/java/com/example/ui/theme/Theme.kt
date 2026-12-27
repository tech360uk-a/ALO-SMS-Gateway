package com.example.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp

private val AloDarkColorScheme = darkColorScheme(
    primary = AloBlueAccessibleDark,
    onPrimary = AloBgDark,
    primaryContainer = AloPrimaryContainerDark,
    onPrimaryContainer = AloTextDark,
    secondary = AloSuccessDark,
    onSecondary = AloBgDark,
    secondaryContainer = AloSuccessContainerDark,
    onSecondaryContainer = AloSuccessDark,
    tertiary = AloOrangeAccessibleDark,
    onTertiary = AloBgDark,
    tertiaryContainer = AloAccentContainerDark,
    onTertiaryContainer = AloOrangeAccessibleDark,
    error = AloErrorDark,
    onError = AloBgDark,
    errorContainer = AloErrorContainerDark,
    onErrorContainer = AloErrorDark,
    background = AloBgDark,
    onBackground = AloTextDark,
    surface = AloSurfaceDark,
    onSurface = AloTextDark,
    surfaceVariant = AloSurfaceElevatedDark,
    onSurfaceVariant = AloMutedDark,
    outline = AloBorderDark,
    outlineVariant = AloBorderStrongDark
)

private val AloLightColorScheme = lightColorScheme(
    primary = AloBlue,
    onPrimary = AloWhite,
    primaryContainer = AloPrimaryContainerLight,
    onPrimaryContainer = AloNavy,
    secondary = AloNavy,
    onSecondary = AloWhite,
    secondaryContainer = AloSurfaceElevatedLight,
    onSecondaryContainer = AloNavy,
    tertiary = AloOrangeAccessibleLight,
    onTertiary = AloWhite,
    tertiaryContainer = AloAccentContainerLight,
    onTertiaryContainer = AloOrangeAccessibleLight,
    error = AloErrorLight,
    onError = AloWhite,
    errorContainer = AloErrorContainerLight,
    onErrorContainer = AloErrorLight,
    background = AloBgLight,
    onBackground = AloTextLight,
    surface = AloSurfaceLight,
    onSurface = AloTextBodyLight,
    surfaceVariant = AloSurfaceElevatedLight,
    onSurfaceVariant = AloMutedLight,
    outline = AloBorderLight,
    outlineVariant = AloBorderStrongLight
)

private val AloShapes = Shapes(
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp)
)

@Composable
fun AloGatewayTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    val colorScheme = if (darkTheme) AloDarkColorScheme else AloLightColorScheme
    MaterialTheme(
        colorScheme = colorScheme,
        typography = AloTypography,
        shapes = AloShapes,
        content = content
    )
}
