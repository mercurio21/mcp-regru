import { z } from 'zod';
import { RegruError } from '../regru.ts';

export const domain = z.string().describe('Имя домена, например example.ru (кириллические имена можно писать как есть)');
export const domainsList = z.array(z.string()).min(1).max(50).describe('Домены (до 50). Один запрос на всех, результат по каждому отдельно');

/** `domains: [{dname}]` as REG.API wants it; lowercases and rejects obvious junk. */
export function dn(list: string[]): Array<{ dname: string }> {
  return list.map((s) => {
    const d = s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!/^[^\s/:]+\.[^\s/:]+$/.test(d)) throw new RegruError(`Не похоже на имя домена: «${s}». Нужно вида example.ru.`);
    return { dname: d };
  });
}

export function one(s: string): string {
  return dn([s])[0].dname;
}

export const payment = {
  ok_if_no_money: z.boolean().optional().describe('Если на счёте не хватает денег: true — создать неоплаченный счёт (заявка исполнится после оплаты), false/не указано — вернуть ошибку NOT_ENOUGH_MONEY и ничего не делать'),
};
