import { isOwn } from '@antiphon/shared/desk/pages';

export const isOwnPage = (url: string): boolean => URL.canParse(url) && isOwn(new URL(url));
