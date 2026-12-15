package com.example

/**
 * 订单接口。
 */
interface Api {
    /** 返回订单详情。 */
    fun detail(id: Long): String

    fun defaultName(): String = "api"
}
