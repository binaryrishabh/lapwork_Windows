import React from 'react';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsInSimple,
  ArrowsOutSimple,
  BookOpen,
  Calendar,
  CaretDown,
  CaretLeft,
  CaretRight,
  ChartBar,
  Check,
  Clock,
  ClockCounterClockwise,
  Database,
  DotsThree,
  DotsThreeVertical,
  DownloadSimple,
  Eye,
  Flame,
  FloppyDisk,
  Gear,
  Info,
  MagnifyingGlass,
  Microphone,
  Minus,
  Moon,
  Note,
  Pause,
  PencilSimple,
  Play,
  Plus,
  PushPin,
  SkipForward,
  SlidersHorizontal,
  Sun,
  Target,
  Trash,
  VideoCamera,
  Warning,
  X,
} from '@phosphor-icons/react';

export interface IconProps {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const IconClock: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <Clock size={size} className={className} style={style} />
);

export const IconHistory: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <ClockCounterClockwise size={size} className={className} style={style} />
);

export const IconBarChart: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <ChartBar size={size} className={className} style={style} />
);

export const IconSettings: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <Gear size={size} className={className} style={style} />
);

export const IconPlay: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Play size={size} weight="fill" className={className} style={style} />
);

export const IconPause: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Pause size={size} weight="fill" className={className} style={style} />
);

export const IconSave: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <FloppyDisk size={size} className={className} style={style} />
);

export const IconSkipForward: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <SkipForward size={size} className={className} style={style} />
);

export const IconTrash: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Trash size={size} className={className} style={style} />
);

export const IconEdit: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <PencilSimple size={size} className={className} style={style} />
);

export const IconMinus: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Minus size={size} className={className} style={style} />
);

export const IconPlus: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Plus size={size} className={className} style={style} />
);

export const IconX: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <X size={size} className={className} style={style} />
);

export const IconCheck: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Check size={size} className={className} style={style} />
);

export const IconAlert: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Warning size={size} className={className} style={style} />
);

export const IconInfo: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Info size={size} className={className} style={style} />
);

export const IconSun: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <Sun size={size} className={className} style={style} />
);

export const IconMoon: React.FC<IconProps> = ({ size = 18, className, style }) => (
  <Moon size={size} className={className} style={style} />
);

export const IconMic: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <Microphone size={size} className={className} style={style} />
);

export const IconDatabase: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <Database size={size} className={className} style={style} />
);

export const IconFlame: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Flame size={size} className={className} style={style} />
);

export const IconTarget: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <Target size={size} className={className} style={style} />
);

export const IconSearch: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <MagnifyingGlass size={size} className={className} style={style} />
);

export const IconCalendar: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <Calendar size={size} className={className} style={style} />
);

export const IconChevronDown: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <CaretDown size={size} className={className} style={style} />
);

export const IconChevronLeft: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <CaretLeft size={size} className={className} style={style} />
);

export const IconChevronRight: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <CaretRight size={size} className={className} style={style} />
);

export const IconMaximize: React.FC<IconProps> = ({ size = 14, className, style }) => (
  <ArrowsOutSimple size={size} className={className} style={style} />
);

export const IconMinimize: React.FC<IconProps> = ({ size = 14, className, style }) => (
  <ArrowsInSimple size={size} className={className} style={style} />
);

export const IconFileText: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <Note size={size} className={className} style={style} />
);

export const IconBookOpen: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <BookOpen size={size} className={className} style={style} />
);

export const IconDownload: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <DownloadSimple size={size} className={className} style={style} />
);

export const IconVideo: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <VideoCamera size={size} className={className} style={style} />
);

export const IconEye: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <Eye size={size} className={className} style={style} />
);

export const IconDotsThree: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <DotsThree size={size} weight="bold" className={className} style={style} />
);

export const IconDotsVertical: React.FC<IconProps> = ({ size = 16, className, style }) => (
  <DotsThreeVertical size={size} weight="bold" className={className} style={style} />
);

export const IconSliders: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <SlidersHorizontal size={size} className={className} style={style} />
);

export const IconUndo: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <ArrowCounterClockwise size={size} className={className} style={style} />
);

export const IconRefresh: React.FC<IconProps> = ({ size = 15, className, style }) => (
  <ArrowClockwise size={size} className={className} style={style} />
);

export const IconPushPin: React.FC<IconProps & { active?: boolean }> = ({
  size = 14,
  className,
  style,
  active = false,
}) => (
  <PushPin
    size={size}
    weight={active ? 'fill' : 'regular'}
    className={className}
    style={style}
  />
);
