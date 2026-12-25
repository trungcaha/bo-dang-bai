// Metadata decorators used by Postiz providers:
//   Tool & DashboardFunction (@gitroom/nestjs-libraries/integrations/*.decorator)
//   record reflect-metadata so GET /providers & POST /tool inspect and call them 1:1.
//   Rules, Plug, PostPlug remain no-ops for the local Bo dang bai sidecar.
import 'reflect-metadata';

const noop = (..._args: any[]): any => () => undefined;

export function Tool(params: {
  description: string;
  dataSchema: Array<{ key: string; type: string; description: string }>;
}) {
  return function (target: any, propertyKey: string | symbol) {
    const existing = Reflect.getMetadata('custom:tool', target) || [];
    const next = [...existing, { methodName: String(propertyKey), ...params }];
    Reflect.defineMetadata('custom:tool', next, target);
  };
}

export function DashboardFunction() {
  return function (target: any, propertyKey: string | symbol) {
    Reflect.defineMetadata('custom:dashboard_function', true, target, propertyKey);
  };
}

export const Rules = noop;
export const Plug = noop;
export const PostPlug = noop;
