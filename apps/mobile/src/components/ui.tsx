/**
 * The primitives every screen is built from.
 *
 * §1 forbids a component library on the web and the same reasoning applies
 * here: this is a dozen small pieces, and owning them outright is cheaper than
 * fighting someone else's opinion about what a bottom sheet is.
 *
 * A note on blur. `GlassPane` only reaches for a real `BlurView` when asked,
 * because Android's implementation re-renders the region beneath it every
 * frame. That is fine for chrome that stays put — headers, the tab bar, a
 * sheet — and wasteful for the hundred rows of a file list, which get a plain
 * translucent fill that looks the same at rest.
 */

import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import {
  elevation,
  monoStyle,
  radius,
  space,
  text as textSize,
  touch,
  useTheme,
  weight,
  type Theme,
} from '../theme.ts';

export type IconName = keyof typeof Ionicons.glyphMap;

/* ------------------------------------------------------------------ ground */

/**
 * The coloured ground every screen sits on. The gradient is not decoration —
 * it is what the glass panes above are translucent *to*, so without it the
 * whole system collapses into flat grey.
 */
export function Screen({
  children,
  style,
}: {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  return (
    <View style={[{ flex: 1, backgroundColor: theme.ground }, style]}>
      <LinearGradient
        colors={theme.groundTint}
        locations={[0, 0.45, 1]}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      {children}
    </View>
  );
}

/* ------------------------------------------------------------------- glass */

/**
 * A translucent pane with a lit top edge.
 *
 * The edge is the whole trick: a 1px highlight along the top makes a flat
 * translucent rectangle read as a physical sheet catching light. Without it
 * the pane looks like a rendering bug.
 */
export function GlassPane({
  children,
  blur = false,
  level = 'base',
  radius: r = radius.md,
  depth = 1,
  style,
}: {
  children?: ReactNode;
  blur?: boolean;
  level?: 'base' | 'strong' | 'raised';
  radius?: number;
  depth?: 0 | 1 | 2 | 3;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const fill =
    level === 'raised' ? theme.glassRaised : level === 'strong' ? theme.glassStrong : theme.glass;

  const shell: ViewStyle = {
    borderRadius: r,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    overflow: 'hidden',
  };

  const body = (
    <>
      {/* The lit edge. Absolute so it never affects layout. */}
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: 0,
          left: r * 0.5,
          right: r * 0.5,
          height: StyleSheet.hairlineWidth,
          backgroundColor: theme.edge,
        }}
      />
      {children}
    </>
  );

  if (blur && Platform.OS !== 'web') {
    return (
      <View style={[shell, elevation(depth), style]}>
        <BlurView
          tint={theme.blurTint}
          intensity={theme.blurIntensity}
          // Android renders a plain translucent view without this; with it,
          // it does a real backdrop blur.
          experimentalBlurMethod="dimezisBlurView"
          style={{ flex: 1 }}
        >
          <View style={{ flex: 1, backgroundColor: fill }}>{body}</View>
        </BlurView>
      </View>
    );
  }

  return <View style={[shell, { backgroundColor: fill }, elevation(depth), style]}>{body}</View>;
}

/** A pane with the standard interior padding — the common case. */
export function Card({
  children,
  blur,
  style,
}: {
  children: ReactNode;
  blur?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <GlassPane blur={blur} radius={radius.lg} depth={1} style={style}>
      <View style={{ padding: space.s5, gap: space.s3 }}>{children}</View>
    </GlassPane>
  );
}

/* -------------------------------------------------------------------- type */

export function Display({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const theme = useTheme();
  return (
    <Text
      style={[
        {
          color: theme.ink,
          fontSize: textSize.display,
          fontWeight: weight.bold,
          letterSpacing: -0.8,
        },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export function Title({
  children,
  style,
  numberOfLines,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const theme = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[
        { color: theme.ink, fontSize: textSize.title, fontWeight: weight.bold, letterSpacing: -0.4 },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export function Heading({
  children,
  style,
  numberOfLines,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const theme = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[
        { color: theme.ink, fontSize: textSize.heading, fontWeight: weight.semibold, letterSpacing: -0.2 },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export function Body({
  children,
  muted,
  style,
  numberOfLines,
}: {
  children: ReactNode;
  muted?: boolean;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const theme = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[
        {
          color: muted ? theme.inkMuted : theme.ink,
          fontSize: textSize.body,
          fontWeight: weight.regular,
          lineHeight: textSize.body * 1.4,
        },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

/** The small all-caps run-in above a group. */
export function Eyebrow({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
}) {
  const theme = useTheme();
  return (
    <Text
      style={[
        {
          fontSize: textSize.micro,
          letterSpacing: 1.4,
          textTransform: 'uppercase',
          color: theme.inkMuted,
          fontWeight: weight.bold,
        },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

/** Every number, without exception — tabular figures keep counters still. */
export function Mono({
  children,
  muted,
  size = textSize.caption,
  style,
}: {
  children: ReactNode;
  muted?: boolean;
  size?: number;
  style?: StyleProp<TextStyle>;
}) {
  const theme = useTheme();
  return (
    <Text
      style={[
        { color: muted ? theme.inkMuted : theme.ink, fontSize: size },
        monoStyle,
        style,
      ]}
    >
      {children}
    </Text>
  );
}

/* ----------------------------------------------------------------- buttons */

export type ButtonVariant = 'primary' | 'tonal' | 'ghost' | 'danger';

export function Button({
  label,
  onPress,
  variant = 'tonal',
  icon,
  disabled,
  busy,
  full,
  compact,
  style,
}: {
  label: string;
  onPress(): void;
  variant?: ButtonVariant;
  icon?: IconName;
  disabled?: boolean;
  busy?: boolean;
  /** Stretch to the container width — the shape a primary action wants. */
  full?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const primary = variant === 'primary';
  const danger = variant === 'danger';
  const ghost = variant === 'ghost';

  const ink = primary
    ? theme.accentInk
    : danger
      ? theme.signal
      : theme.ink;

  const height = compact ? 40 : touch;

  const inner = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: space.s2,
        paddingHorizontal: compact ? space.s3 : space.s5,
        minHeight: height,
      }}
    >
      {busy ? (
        <ActivityIndicator color={ink} size="small" />
      ) : (
        <>
          {icon ? <Ionicons name={icon} size={compact ? 16 : 18} color={ink} /> : null}
          <Text
            numberOfLines={1}
            style={{
              color: ink,
              fontSize: compact ? textSize.label : textSize.body,
              fontWeight: weight.semibold,
              letterSpacing: -0.1,
            }}
          >
            {label}
          </Text>
        </>
      )}
    </View>
  );

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      style={({ pressed }) => [
        {
          opacity: disabled ? 0.4 : pressed ? 0.82 : 1,
          transform: [{ scale: pressed ? 0.98 : 1 }],
          borderRadius: radius.full,
          overflow: 'hidden',
          alignSelf: full ? 'stretch' : 'flex-start',
        },
        !primary && {
          backgroundColor: ghost ? 'transparent' : danger ? theme.signalWash : theme.glassStrong,
          borderWidth: ghost ? 0 : StyleSheet.hairlineWidth,
          borderColor: danger ? theme.signal : theme.border,
        },
        primary && elevation(1, theme.accent),
        style,
      ]}
    >
      {primary ? (
        <LinearGradient
          colors={theme.accentGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
        >
          {inner}
        </LinearGradient>
      ) : (
        inner
      )}
    </Pressable>
  );
}

/** A round icon-only control, for chrome where a word would not fit. */
export function IconButton({
  icon,
  onPress,
  label,
  active,
  size = touch,
  tone = 'default',
}: {
  icon: IconName;
  onPress(): void;
  /** Screen readers get this; it is never drawn. */
  label: string;
  active?: boolean;
  size?: number;
  tone?: 'default' | 'danger';
}) {
  const theme = useTheme();
  const ink = tone === 'danger' ? theme.signal : active ? theme.accent : theme.ink;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!active }}
      hitSlop={6}
      style={({ pressed }) => ({
        width: size,
        height: size,
        borderRadius: radius.full,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: active
          ? theme.accentWash
          : pressed
            ? theme.glassStrong
            : theme.glass,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: active ? theme.accent : theme.border,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <Ionicons name={icon} size={size * 0.42} color={ink} />
    </Pressable>
  );
}

/** A selectable pill — roots, filters, breadcrumbs. */
export function Chip({
  label,
  onPress,
  active,
  icon,
}: {
  label: string;
  onPress(): void;
  active?: boolean;
  icon?: IconName;
}) {
  const theme = useTheme();
  const ink = active ? theme.accentInk : theme.ink;

  const inner = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.s2,
        paddingHorizontal: space.s4,
        height: 38,
      }}
    >
      {icon ? <Ionicons name={icon} size={15} color={ink} /> : null}
      <Text
        style={{ color: ink, fontSize: textSize.label, fontWeight: weight.semibold }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      accessibilityLabel={label}
      style={({ pressed }) => [
        {
          borderRadius: radius.full,
          overflow: 'hidden',
          opacity: pressed ? 0.8 : 1,
        },
        !active && {
          backgroundColor: theme.glass,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.border,
        },
      ]}
    >
      {active ? (
        <LinearGradient colors={theme.accentGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}>
          {inner}
        </LinearGradient>
      ) : (
        inner
      )}
    </Pressable>
  );
}

/* ------------------------------------------------------------------ fields */

export function Field({
  value,
  onChangeText,
  placeholder,
  label,
  error,
  icon,
  mono,
  big,
  onSubmitEditing,
  inputMode,
  maxLength,
  autoCapitalize = 'none',
}: {
  value: string;
  onChangeText(next: string): void;
  placeholder?: string;
  label: string;
  error?: string | null;
  icon?: IconName;
  mono?: boolean;
  /** The PIN treatment — oversized, spaced, centred. */
  big?: boolean;
  onSubmitEditing?(): void;
  inputMode?: 'text' | 'url' | 'numeric';
  maxLength?: number;
  autoCapitalize?: 'none' | 'sentences' | 'words';
}) {
  const theme = useTheme();

  return (
    <View style={{ gap: space.s2 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.s3,
          paddingHorizontal: space.s4,
          borderRadius: big ? radius.md : radius.full,
          backgroundColor: theme.glass,
          borderWidth: 1,
          borderColor: error ? theme.signal : theme.border,
          minHeight: big ? 72 : touch + 4,
        }}
      >
        {icon && !big ? <Ionicons name={icon} size={18} color={theme.inkMuted} /> : null}
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={theme.inkFaint}
          autoCapitalize={autoCapitalize}
          autoCorrect={false}
          inputMode={inputMode}
          maxLength={maxLength}
          onSubmitEditing={onSubmitEditing}
          accessibilityLabel={label}
          style={[
            {
              flex: 1,
              color: theme.ink,
              fontSize: big ? 30 : textSize.body,
              fontWeight: big ? weight.bold : weight.regular,
              paddingVertical: space.s3,
            },
            big && { letterSpacing: 12, textAlign: 'center' },
            (mono || big) && monoStyle,
          ]}
        />
      </View>
      {error ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s2, paddingHorizontal: space.s3 }}>
          <Ionicons name="alert-circle" size={14} color={theme.signal} />
          <Text style={{ color: theme.signal, fontSize: textSize.caption, flex: 1 }}>{error}</Text>
        </View>
      ) : null}
    </View>
  );
}

/* ---------------------------------------------------------------- feedback */

export function Divider({ inset = 0 }: { inset?: number }) {
  const theme = useTheme();
  return (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        backgroundColor: theme.border,
        marginLeft: inset,
      }}
    />
  );
}

/**
 * A progress rail. `indeterminate` draws a full-width wash instead of a
 * measured fill, for the case where the total is not known yet.
 */
export function ProgressRail({
  percent,
  tone = 'flow',
  height = 4,
}: {
  percent: number;
  tone?: 'flow' | 'accent' | 'signal';
  height?: number;
}) {
  const theme = useTheme();
  const colours: [string, string] =
    tone === 'signal'
      ? [theme.signal, theme.signal]
      : tone === 'accent'
        ? theme.accentGradient
        : [theme.flow, theme.accent];

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(percent) }}
      style={{
        height,
        borderRadius: radius.full,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)',
        overflow: 'hidden',
      }}
    >
      <LinearGradient
        colors={colours}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={{ width: `${Math.max(0, Math.min(100, percent))}%`, height }}
      />
    </View>
  );
}

/** A small count or status marker. */
export function Badge({
  children,
  tone = 'accent',
}: {
  children: ReactNode;
  tone?: 'accent' | 'flow' | 'signal' | 'quiet';
}) {
  const theme = useTheme();
  const map = {
    accent: [theme.accentWash, theme.accent],
    flow: [theme.flowWash, theme.flow],
    signal: [theme.signalWash, theme.signal],
    quiet: [theme.glassStrong, theme.inkMuted],
  } as const;
  const [fill, ink] = map[tone];

  return (
    <View
      style={{
        paddingHorizontal: space.s2,
        height: 22,
        minWidth: 22,
        borderRadius: radius.full,
        backgroundColor: fill,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={[{ color: ink, fontSize: textSize.micro, fontWeight: weight.bold }, monoStyle]}>
        {children}
      </Text>
    </View>
  );
}

/** State the fact, then offer the way out. */
export function Empty({
  title,
  detail,
  icon = 'file-tray-outline',
  children,
}: {
  title: string;
  detail?: string;
  icon?: IconName;
  children?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingHorizontal: space.s7,
        paddingVertical: space.s8,
        alignItems: 'center',
        gap: space.s4,
      }}
    >
      <View
        style={{
          width: 76,
          height: 76,
          borderRadius: radius.full,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.glass,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.border,
        }}
      >
        <Ionicons name={icon} size={32} color={theme.inkMuted} />
      </View>
      <Heading style={{ textAlign: 'center' }}>{title}</Heading>
      {detail ? (
        <Body muted style={{ textAlign: 'center' }}>
          {detail}
        </Body>
      ) : null}
      {children ? <View style={{ marginTop: space.s2, gap: space.s3 }}>{children}</View> : null}
    </View>
  );
}

/* ------------------------------------------------------------------ glyphs */

/** Maps a server-side `kind` onto an icon and a colour. */
export function glyphFor(kind: string, isDir: boolean): { icon: IconName; tone: 'accent' | 'flow' | 'quiet' } {
  if (isDir) return { icon: 'folder', tone: 'accent' };
  switch (kind) {
    case 'image':
      return { icon: 'image', tone: 'flow' };
    case 'video':
      return { icon: 'videocam', tone: 'flow' };
    case 'audio':
      return { icon: 'musical-notes', tone: 'flow' };
    case 'pdf':
      return { icon: 'document-text', tone: 'accent' };
    case 'text':
    case 'code':
      return { icon: 'code-slash', tone: 'accent' };
    case 'archive':
      return { icon: 'file-tray-full', tone: 'quiet' };
    default:
      return { icon: 'document', tone: 'quiet' };
  }
}

/** The rounded tile that stands in for a file with no thumbnail. */
export function FileGlyph({
  kind,
  isDir,
  size = 44,
}: {
  kind: string;
  isDir: boolean;
  size?: number;
}) {
  const theme = useTheme();
  const { icon, tone } = glyphFor(kind, isDir);
  const fill =
    tone === 'accent' ? theme.accentWash : tone === 'flow' ? theme.flowWash : theme.glassStrong;
  const ink = tone === 'accent' ? theme.accent : tone === 'flow' ? theme.flow : theme.inkMuted;

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.32,
        backgroundColor: fill,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Ionicons name={icon} size={size * 0.48} color={ink} />
    </View>
  );
}

/* ------------------------------------------------------------------- sheet */

/**
 * The grabber bar at the top of a bottom sheet. Sheets themselves are composed
 * per screen out of `Modal` + `GlassPane`, because each one needs different
 * padding and only the handle is genuinely shared.
 */
export function SheetHandle() {
  const theme = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingTop: space.s3, paddingBottom: space.s2 }}>
      <View
        style={{
          width: 40,
          height: 4,
          borderRadius: radius.full,
          backgroundColor: theme.inkFaint,
        }}
      />
    </View>
  );
}

/** A full-width tappable row inside a sheet. */
export function SheetAction({
  label,
  icon,
  onPress,
  tone = 'default',
  busy,
}: {
  label: string;
  icon: IconName;
  onPress(): void;
  tone?: 'default' | 'danger';
  busy?: boolean;
}) {
  const theme = useTheme();
  const ink = tone === 'danger' ? theme.signal : theme.ink;

  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.s4,
        paddingHorizontal: space.s4,
        minHeight: 56,
        borderRadius: radius.sm,
        backgroundColor: pressed ? theme.glassStrong : 'transparent',
      })}
    >
      <View
        style={{
          width: 36,
          height: 36,
          borderRadius: radius.full,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: tone === 'danger' ? theme.signalWash : theme.glassStrong,
        }}
      >
        {busy ? (
          <ActivityIndicator size="small" color={ink} />
        ) : (
          <Ionicons name={icon} size={18} color={ink} />
        )}
      </View>
      <Text style={{ color: ink, fontSize: textSize.body, fontWeight: weight.medium, flex: 1 }}>
        {label}
      </Text>
    </Pressable>
  );
}

export { useTheme, Ionicons };
export type { Theme };
